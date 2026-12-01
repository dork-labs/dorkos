import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';

/** Host features proven by the Doe adapter; the app calls this runtime DorkOS. */
export const DOE_CAPABILITIES: RuntimeCapabilities = {
  type: 'doe',
  supportsResume: true,
  supportsMcp: true,
  supportsManagedMcpServers: true,
  supportsCostTracking: true,
  supportsToolApproval: true,
  supportsQuestionPrompt: false,
  supportsPlugins: true,
  supportsAccounts: false,
  // A fresh facade runs each turn against durable model records, without an idle process.
  supportsPersistentSession: false,
  supportsSteer: true,
  supportsContextStaging: false,
  // Builder work stays owned by its turn (RT-LIFE-03), so none outlives one.
  wakesForLostBackgroundWork: false,
  // Measured with Doe on OpenRouter (spec `turns-survive-restarts` §7.6, T19c):
  // a process killed mid-tool leaves the call stored with no result. The next
  // turn's start stores an error result saying its outcome is unknown
  // (`packages/doe/src/interrupted-tool-calls.ts`), and the agent checked what
  // it had done, redid the cut step and finished.
  continuesInterruptedTurn: true,
  nativeContext: [],
  logBackedHistory: true,
  mediaOutput: 'none',
  permissionModes: {
    supported: true,
    default: 'default',
    // The engine approval callback accepts allow/deny, never a model-facing reason.
    denyReason: false,
    values: [
      {
        id: 'default',
        label: 'Ask first',
        stop: 'ask',
        asks: 'always',
        reach: 'edit',
        description: 'Reads freely and asks before changes.',
        promise: 'Reads files freely. Changes need approval; commands need full autonomy.',
      },
      {
        id: 'acceptEdits',
        label: 'Auto edits',
        stop: 'act',
        asks: 'when-risky',
        reach: 'edit',
        description: 'Edits working files freely. Other actions need approval.',
        promise: 'Edits working files freely. Other actions ask; commands need full autonomy.',
      },
      {
        id: 'bypassPermissions',
        label: 'Full autonomy',
        stop: 'autonomy',
        asks: 'never',
        reach: 'everything',
        description: 'Works without approval prompts, including commands.',
        promise: 'Works without approval prompts. Commands can reach outside working files.',
      },
    ],
  },
  settings: {
    configSection: 'doe',
    supportsEffort: false,
    sections: [{ kind: 'credits-runs-on' }, { kind: 'runtime-usage' }],
  },
  commandIntents: { compact: { supported: true } },
  credits: { protocol: 'anthropic-messages', scope: 'conversation' },
  // Not yet: its file tools refuse the shared protected list (`approvals.ts`),
  // but its shell is not checked against it (DOR-4445), and an agent outside the
  // data folder can change its own setup below Full (DOR-3598).
  guards: { protectedPaths: false, ownFolder: false },
  features: {},
};
