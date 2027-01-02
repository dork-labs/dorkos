/**
 * Runtime capability rows for the DorkOS features that call into agent runtimes.
 *
 * @module test-utils/runtime-capability-product
 */
import type { MatrixCell, RuntimeCapability } from './runtime-capability-types.js';

const TOOL_CALLS =
  'apps/server/src/services/runtimes/connector-mcp/__tests__/native-tools-witness.test.ts';
const ROOM_CONTEXT =
  'apps/server/src/services/runtimes/shared/__tests__/room-context-runtime-neutrality.test.ts';
const ROOM_REPLIES = 'apps/e2e/tests/rooms/room-tool-only-replies.spec.ts';
const CODEX_ROOM_REPLIES =
  'apps/server/src/services/runtimes/codex/__tests__/tool-turn/room-timeline.test.ts';
const OPENCODE_ROOM_REPLIES =
  'apps/server/src/services/runtimes/opencode/__tests__/tool-turn/room-timeline.test.ts';
const DOE_ROOM_REPLIES =
  'apps/server/src/services/runtimes/doe/__tests__/registered-room-dispatch.test.ts';
const TASK_RUN =
  'apps/server/src/services/tasks/__tests__/task-scheduler/task-scheduler.runtimes.test.ts';
const SCHEDULED_RUN =
  'apps/server/src/services/tasks/__tests__/task-scheduler/task-scheduler.relay.test.ts';
const RELAY_DELIVERY =
  'apps/server/src/services/relay/__tests__/agent-subject-target-runtime.integration.test.ts';
const EXTENSION_LIST =
  'apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/extension-tool-listing.test.ts';
const CODEX_EXTENSION_LIST =
  'apps/server/src/services/runtimes/codex/__tests__/tool-turn/extension-tool-listing.test.ts';
const OPENCODE_EXTENSION_LIST =
  'apps/server/src/services/runtimes/opencode/__tests__/tool-turn/extension-tool-listing.test.ts';
const DOE_EXTENSION_LIST =
  'apps/server/src/services/runtimes/doe/__tests__/extension-tool-listing.test.ts';
const KEEP_AWAKE = 'apps/server/src/services/core/keep-awake/__tests__/hold-during-turn.test.ts';
const CODEX_KEEP_AWAKE =
  'apps/server/src/services/runtimes/codex/__tests__/codex-keep-awake.test.ts';

function tested(tier: 'U' | 'E', file: string, ...titles: string[]): MatrixCell {
  return {
    status: 'supported',
    evidence: [tier],
    references: titles.map((title) => ({ tier, file, title })),
  };
}

/** Retain the deterministic test when adding a versioned live receipt. */
function withLiveCheck(
  unit: MatrixCell,
  caseId: string,
  runtimeVersion: string,
  receipt: string
): MatrixCell {
  return {
    ...unit,
    evidence: [...(unit.evidence ?? []), 'L'],
    references: [
      ...(unit.references ?? []),
      {
        tier: 'L',
        file: `contributing/capabilities/runtime-evidence/${receipt}.json`,
        runtimeVersion,
        caseId,
      },
    ],
  };
}

const SCRIPTED_CONFORMANCE =
  'apps/server/src/services/runtimes/test-mode/__tests__/conformance.test.ts';
const SCRIPTED_RESTART = tested(
  'U',
  'apps/server/src/services/runtimes/test-mode/__tests__/test-mode-runtime.test.ts',
  'continues a scripted chat under the same ID after rebuilding from the event store'
);

/** The scripted tool waits for an answer and covers both outcomes. */
const scriptedToolApproval: MatrixCell = {
  ...tested(
    'U',
    'apps/server/src/services/runtimes/test-mode/__tests__/interactive-scenarios.test.ts',
    'blocks on the approval, then runs the tool when it is approved',
    'refuses the tool when it is denied, and carries the reason'
  ),
  status: 'partial',
  reason:
    'The scripted scenario waits for approval and honors a refusal. The scenario chooses when to ask, so it does not test permission mode selection.',
};

/** The scripted runtime can exercise host behavior even when a model would have to do the rest. */
export const SCRIPTED = {
  approval: scriptedToolApproval,
  resume: {
    ...SCRIPTED_RESTART,
    status: 'partial',
    reason:
      'A fresh runtime restores the chat history from the event store. The script answers each message independently.',
  },
  sessionId: {
    ...SCRIPTED_RESTART,
    status: 'partial',
    reason:
      'The same ID appears in the list after each send. A fresh runtime starts with an empty list.',
  },
  fork: { status: 'not-supported', reason: 'Test Mode always returns null from forkSession.' },
  instructions: { status: 'n/a', reason: 'The script runs without a model or a system prompt.' },
  grants: {
    ...tested(
      'U',
      SCRIPTED_CONFORMANCE,
      'uses the room copy for a scripted diff only while the turn has a write grant'
    ),
    status: 'partial',
    reason:
      'A scripted diff uses the room copy only with a write grant. The script has no file tools to enforce access.',
  },
} satisfies Record<string, MatrixCell>;

/** A subsequent Claude Code turn delivers the helper's report once. */
export const CLAUDE_WAKE_EVIDENCE: MatrixCell = {
  ...tested(
    'U',
    'apps/server/src/services/runtimes/claude-code/sessions/__tests__/session-turn-windows/session-turn-windows.helpers.test.ts',
    'opens no turn for the helper, and shows its report once, in the turn that delivers it'
  ),
  status: 'partial',
  reason:
    'Helpers, shells and session timers report back on a warm session. Async hooks and durable timers do not.',
  ticket: 'DOR-2717',
};

const CODEX_RESTART = '[offline Linux ARM64 test](../../apps/e2e/codex-native/host-restart.ts)';

/** The resumed Codex turn receives the earlier exchange after the server restarts. */
export const CODEX_RESUME_EVIDENCE: MatrixCell = {
  ...tested(
    'U',
    'apps/server/src/services/runtimes/codex/app-server/__tests__/app-server-transport.test.ts',
    'resumes the old thread cold after a restart in the window before a fork binds'
  ),
  status: 'partial',
  reason: `In an ${CODEX_RESTART}, the resumed Codex turn receives the earlier messages after the DorkOS server restarts. Live models remain unverified.`,
};

/** The same chat and native thread IDs survive a server restart and another send. */
export const CODEX_SESSION_ID_EVIDENCE: MatrixCell = {
  ...tested(
    'U',
    'apps/server/src/services/runtimes/codex/__tests__/codex-runtime.test.ts',
    'hydrateSessions restores the session list with title and preview after a simulated restart'
  ),
  reason: `After a server restart, the ${CODEX_RESTART} found the original chat ID in the list before the next send. The resumed turn kept both IDs. A fresh chat used a separate thread.`,
};

/** The OpenCode session restores native history from a reopened binding. */
export const OPENCODE_RESUME_EVIDENCE: MatrixCell = {
  ...tested(
    'U',
    'apps/server/src/services/runtimes/opencode/__tests__/session-mapper/session-mapper.ids.test.ts',
    'serves history under the original id after a restart without a rebuild re-list'
  ),
  status: 'partial',
  reason:
    'Offline checks cover an [OpenCode restart](../../apps/server/src/services/runtimes/opencode/__tests__/package-grants.binary.test.ts) and a [graceful DorkOS restart on Linux x64](../../apps/e2e/README.md#native-opencode-restart-test). Only the resumed chat sent its earlier exchange to the scripted model. Resume with a live model remains unverified.',
};

/** The OpenCode chat is listed with its original ID and resumes with the same native ID. */
export const OPENCODE_SESSION_ID_EVIDENCE: MatrixCell = {
  status: 'supported',
  evidence: ['U'],
  reason:
    'After a graceful restart, the [offline Linux x64 check](../../apps/e2e/README.md#native-opencode-restart-test) received the original chat ID on the live list before another fetch. The next send to the scripted model kept both the DorkOS and OpenCode IDs.',
  references: [
    {
      tier: 'U',
      file: 'apps/server/src/services/runtimes/opencode/__tests__/session-map.test.ts',
      title: 're-lists the same OpenCode session under its ORIGINAL DorkOS id after a restart',
    },
    {
      tier: 'U',
      file: 'apps/server/src/services/runtimes/opencode/__tests__/cold-session-list.test.ts',
      title:
        'finishes a timed-out cold list through the registry stream once, sharing the owned project read',
    },
  ],
};

/** Each transport demonstrates tool access independently of the runtime's supportsMcp flag. */
export const DORKOS_TOOL_CAPABILITY: RuntimeCapability = {
  id: 'RT-MCP-01',
  group: 'MCP',
  title: 'DorkOS’s own tools',
  expected: 'The agent can list and call DorkOS tools during its turn, subject to its permissions.',
  cells: {
    'claude-code': tested(
      'U',
      TOOL_CALLS,
      'Claude Code lists and calls through the in-process SDK MCP server'
    ),
    codex: tested(
      'U',
      TOOL_CALLS,
      'Codex lists and calls DorkOS tools through its generated MCP entry'
    ),
    opencode: tested(
      'U',
      TOOL_CALLS,
      'OpenCode lists and calls DorkOS tools through its generated MCP entry'
    ),
    doe: tested('U', TOOL_CALLS, 'Doe discovers and executes the real host tool over the listener'),
    'test-mode': { status: 'n/a', reason: 'Room scripts call capabilities directly without MCP.' },
  },
};

// All five runtimes enter the same registry decorator before a streamed turn.
const SHARED_CHAT_HOLD = tested(
  'U',
  KEEP_AWAKE,
  'holds a turn on any runtime resolved from runtimeRegistry, exactly once'
);
const SHARED_SLEEP_ONLY: MatrixCell = {
  status: 'n/a',
  reason: 'DorkOS uses the shared hold for this runtime.',
};

/** Product rows with the exact test cases that exercise their claimed behavior. */
export const PRODUCT_RUNTIME_CAPABILITIES: readonly RuntimeCapability[] = [
  {
    id: 'RT-ROOM-01',
    group: 'ROOM',
    title: 'Carry room messages as context',
    expected: 'A room turn receives member messages inside a labeled room context block.',
    cells: {
      'claude-code': tested('U', ROOM_CONTEXT, 'carries room context for Claude Code'),
      codex: tested('U', ROOM_CONTEXT, 'carries room context for Codex'),
      opencode: tested('U', ROOM_CONTEXT, 'carries room context for OpenCode'),
      doe: tested(
        'U',
        DOE_ROOM_REPLIES,
        'persists exactly one addressed Doe room reply from the ordinary dispatcher'
      ),
      'test-mode': {
        ...tested(
          'U',
          SCRIPTED_CONFORMANCE,
          'hands the scripted room turn the member’s message as room context'
        ),
        status: 'partial',
        reason:
          'The script receives the member’s message as structured room context. It builds no prompt for a model.',
      },
    },
  },
  {
    id: 'RT-ROOM-02',
    group: 'ROOM',
    title: 'Post one reply to the room',
    expected:
      'A reply posted through the room capability appears once, and a quiet turn nobody asked for leaves the room unchanged.',
    cells: {
      'claude-code': tested(
        'U',
        'apps/server/src/services/runtimes/claude-code/__tests__/room-timeline.test.ts',
        'posts one addressed Claude Code room reply and keeps an unaddressed turn private'
      ),
      codex: tested(
        'U',
        CODEX_ROOM_REPLIES,
        'posts one addressed Codex room reply and keeps an unaddressed turn private'
      ),
      opencode: tested(
        'U',
        OPENCODE_ROOM_REPLIES,
        'posts one addressed OpenCode room reply and keeps an unaddressed turn private'
      ),
      doe: tested(
        'U',
        DOE_ROOM_REPLIES,
        'persists exactly one addressed Doe room reply from the ordinary dispatcher',
        'settles an unaddressed Doe room turn privately and clears its working claim'
      ),
      'test-mode': tested(
        'E',
        ROOM_REPLIES,
        'a tool-only reply lands once, and its own narration never reaches the room',
        'nobody asked, so a quiet turn leaves the room unchanged and the pill clears'
      ),
    },
  },
  {
    id: 'RT-TASK-01',
    group: 'TASK',
    title: 'Run a task on its chosen runtime',
    expected:
      'A scheduled run uses its named runtime and records a failure without starting a turn elsewhere when that runtime is disabled.',
    cells: {
      'claude-code': tested('U', SCHEDULED_RUN, 'runs only on Claude Code or records its absence'),
      codex: tested(
        'U',
        TASK_RUN,
        'runs on the runtime the task names, and stamps the resolved runtime and model',
        'fails the run loudly when the named runtime is not turned on, and starts no turn'
      ),
      opencode: tested(
        'U',
        SCHEDULED_RUN,
        'runs a scheduled task only on OpenCode or records its absence'
      ),
      doe: withLiveCheck(
        tested('U', SCHEDULED_RUN, 'runs a scheduled task only on Doe or records its absence'),
        'RT-TASK-01',
        '0.169.2',
        'doe-0.169.2-ollama'
      ),
      'test-mode': tested(
        'U',
        SCHEDULED_RUN,
        'runs a scheduled task only on Test Mode or records its absence'
      ),
    },
  },
  {
    id: 'RT-RELAY-01',
    group: 'RELAY',
    title: 'Deliver to the target agent’s runtime',
    expected:
      'An agent message reaches the registered runtime named by the target’s manifest and starts one turn there.',
    cells: {
      'claude-code': tested('U', RELAY_DELIVERY, 'answers a claude-code agent on claude-code'),
      codex: tested(
        'U',
        RELAY_DELIVERY,
        'answers a codex agent on codex, not on the default runtime'
      ),
      opencode: tested(
        'U',
        RELAY_DELIVERY,
        'answers an opencode agent on opencode despite the Claude Code default'
      ),
      doe: withLiveCheck(
        tested('U', RELAY_DELIVERY, 'answers a doe agent on doe despite the Claude Code default'),
        'RT-RELAY-01',
        '0.169.2',
        'doe-0.169.2-ollama'
      ),
      'test-mode': {
        status: 'n/a',
        reason: 'An agent manifest cannot name Test Mode as its runtime.',
      },
    },
  },
  {
    id: 'RT-EXT-01',
    group: 'EXT',
    title: 'List accepted extension tools',
    expected:
      'The session tool list includes accepted extension tools alongside built-in tools and drops extension tools when unregistered.',
    cells: {
      'claude-code': withLiveCheck(
        tested(
          'U',
          EXTENSION_LIST,
          'lists every core tool and the accepted extension tools, and never the refused one'
        ),
        'RT-EXT-01',
        '2.1.357',
        'claude-code-2.1.357-extension'
      ),
      codex: withLiveCheck(
        tested(
          'U',
          CODEX_EXTENSION_LIST,
          'keeps Codex built-in tools and lists an accepted extension until unregistration'
        ),
        'RT-EXT-01',
        '0.180.0',
        'codex-0.180.0-extension'
      ),
      opencode: withLiveCheck(
        tested(
          'U',
          OPENCODE_EXTENSION_LIST,
          'keeps OpenCode built-in tools and lists an accepted extension until unregistration'
        ),
        'RT-EXT-01',
        '1.19.6',
        'opencode-1.19.6-extension'
      ),
      doe: withLiveCheck(
        tested(
          'U',
          DOE_EXTENSION_LIST,
          'keeps Doe built-ins and discovers only accepted extension tools until unregistration'
        ),
        'RT-EXT-01',
        '0.169.2',
        'doe-0.169.2-extension'
      ),
      'test-mode': { status: 'n/a', reason: 'The script has no extension tool list.' },
    },
  },
  {
    id: 'RT-AWAKE-01',
    group: 'AWAKE',
    title: 'Hold keep-awake during an active chat turn',
    expected:
      'A streamed chat turn through the runtime registry adds one hold to the shared keep-awake counter and releases it when the turn ends.',
    cells: {
      'claude-code': SHARED_CHAT_HOLD,
      codex: SHARED_CHAT_HOLD,
      opencode: SHARED_CHAT_HOLD,
      doe: SHARED_CHAT_HOLD,
      'test-mode': SHARED_CHAT_HOLD,
    },
  },
  {
    id: 'RT-AWAKE-02',
    group: 'AWAKE',
    title: 'Apply keep-awake in the runtime’s own process',
    expected:
      'The runtime receives the idle sleep setting when keep-awake applies and reloads the session before its next turn after the setting changes.',
    cells: {
      'claude-code': SHARED_SLEEP_ONLY,
      codex: tested(
        'U',
        CODEX_KEEP_AWAKE,
        'loads the thread with features.prevent_idle_sleep while keep-awake applies',
        'leaves it out while keep-awake does not apply',
        'reloads the thread before its next turn when the keep-awake setting changes'
      ),
      opencode: SHARED_SLEEP_ONLY,
      doe: SHARED_SLEEP_ONLY,
      'test-mode': SHARED_SLEEP_ONLY,
    },
  },
];
