/**
 * How the runtime setup reads, and this computer's own reads, refuse over HTTP
 * once the capability mount serves them (DOR-4978): the hand routes' problem
 * codes and sentences, kept. A capability throws a `CapabilityToolError` whose
 * problem comes from a fixed table (`routes/capability-refusals.ts`);
 * {@link RUNTIME_TOOL_REFUSALS} is this folder's part of it, and the
 * capabilities throw only these sentences.
 *
 * @module services/core/runtime-doors/runtime-read-refusals
 */
import { z } from 'zod';
import { PERSON_BAR_CROSS_SITE } from '@dorkos/shared/capabilities';
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';
import type { ProblemCode } from '@dorkos/shared/problem';
import { ACCOUNT_RULE_TOOL_REFUSALS } from './account-rules/account-rule-words.js';

/** Every sentence the runtime reads refuse with, as the hand routes said it. */
export const RUNTIME_READ_SENTENCES = {
  notReady: 'Runtime settings are not ready yet.',
  connectNotLocal: 'Runtime connect actions are only available on this computer.',
  modelNotLocal: 'Model setup is only available on this computer.',
  usageUnavailable: 'Account usage is not available yet.',
  foundFailed: 'Could not look for Claude account folders.',
  eligibilityFailed: 'Could not read which accounts may work here.',
  keyFailed: 'Could not read your saved key.',
  setupFailed: 'Could not read your saved settings.',
  modelSetupFailed: 'Could not read your model setup.',
  outsideFolder: 'That folder is outside the folders DorkOS may open.',
  // Keeping credits out of a chat's project (`account-rules/project-credits-capability.ts`), as the hand route said.
  projectCreditsNoChat: 'DorkOS couldn’t find that chat’s folder.',
  projectCreditsNoProject:
    'This folder isn’t in a project (a git repository), so there is no project to ' +
    'keep credits out of. Use your own sign-in for this chat instead.',
  projectCreditsFailed: 'Could not save which accounts this project may use.',
  // The turn controls (`turn-control-capabilities.ts`), as the session hand routes said them.
  turnsNotReady: 'Chats are not ready yet.',
  invalidChatId: 'That chat id isn’t valid.',
  taskNotRunning: 'That task already stopped.',
  taskStopFailed: 'The task couldn’t be stopped. Try again.',
  // A folder's MCP servers (`mcp-config-capability.ts`), as the hand route said them.
  mcpConfigNoPath: 'Send the folder as `path`.',
  noRuntime: 'There is no runtime by that name.',
  mcpConfigFailed: "Couldn't read this folder's MCP servers.",
  // A chat's own reads (`chat-detail-capabilities.ts`), as the hand route and the chain's error
  // answer (`middleware/error-handler.ts`) said them.
  chatAmbiguous: 'This chat ID matches multiple chats.',
  chatHistoryUnavailable: 'Chat history is temporarily unavailable. Try again.',
  chatOutsideBoundary: 'This chat is outside the allowed directory.',
  limitHistoryFailed: 'Couldn’t read the limit history.',
  runtimeGoneUnnamed: "This chat's program isn't running here. Start a new chat to use what is.",
} as const;

/**
 * What a chat pinned to a program this server does not run is told: the chain's
 * `runtime_not_available` answer (`middleware/error-handler.ts`) and the mount's,
 * one sentence.
 *
 * @param runtime - The chat's runtime type, named the way a person sees it.
 */
export function runtimeNotAvailableSentence(runtime: string): string {
  const program = runtimeDisplayName(runtime);
  return `This chat runs on ${program}, which isn't running on this computer. Turn ${program} back on to pick it up, or start a new chat to use what's running now.`;
}

/** The runtimes DorkOS ships, whose `runtime_not_available` sentences the mount may send. */
const SHIPPED_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/**
 * Every sentence this computer's own reads (`computer-read-capabilities.ts`)
 * refuse with, as the hand routes said it.
 */
export const COMPUTER_READ_SENTENCES = {
  notReady: 'DorkOS is still starting. Try again in a moment.',
  chatIdInvalid: 'That isn’t a chat id.',
  chatNotFound: 'No chat with that id.',
  // The document metrics (`debug-read-capabilities.ts`), as the hand route said it.
  docMetricsUnavailable: 'Document metrics are not available.',
  // The hand route answered a bare `internal_error`, whose title is this sentence.
  gitFailed: 'DorkOS hit an error on its side.',
  // The runtime menus (`runtime-menu-capabilities.ts`), as the hand routes said them.
  unknownRuntime: 'No agent program by that name runs here.',
  commandsFailed: 'Couldn’t list the commands. Try again.',
  // A person's chat with no runtime yet, refused as its first Send refuses it (DOR-4440).
  personCrossSite: PERSON_BAR_CROSS_SITE,
} as const;

/** One refusal: its problem code, its fixed sentence, and the other sentences it may say. */
interface RuntimeToolRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
  /** Fields the mount keeps out of the log (`loggableRefusal`). */
  readonly carries?: readonly string[];
  /** The extension members drawn from the refusal, for one that carries more than a sentence. */
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

/** What a chat still opening carries beside its sentence (`sessions.get`), and nothing else. */
const StartPendingMembers = z.object({
  runId: z.string(),
  startState: z.string(),
  startTitle: z.string().optional(),
});

const S = RUNTIME_READ_SENTENCES;
const C = COMPUTER_READ_SENTENCES;

/**
 * The runtime reads' and this computer's reads' tool codes, each with the hand
 * route's problem code and sentence.
 */
export const RUNTIME_TOOL_REFUSALS: Readonly<Record<string, RuntimeToolRefusal>> = {
  RUNTIMES_UNAVAILABLE: { code: 'temporarily_unavailable', detail: S.notReady },
  RUNTIMES_NOT_LOCAL: {
    code: 'operator_only',
    detail: S.connectNotLocal,
    alsoSays: [S.modelNotLocal],
  },
  ACCOUNT_USAGE_UNAVAILABLE: { code: 'temporarily_unavailable', detail: S.usageUnavailable },
  RUNTIMES_READ_FAILED: {
    code: 'internal_error',
    detail: S.foundFailed,
    alsoSays: [S.eligibilityFailed, S.keyFailed, S.setupFailed, S.modelSetupFailed],
  },
  COMPUTER_READS_UNAVAILABLE: { code: 'temporarily_unavailable', detail: C.notReady },
  DEBUG_CHAT_ID_INVALID: { code: 'invalid_request', detail: C.chatIdInvalid },
  DEBUG_CHAT_NOT_FOUND: { code: 'session_not_found', detail: C.chatNotFound },
  DEBUG_DOC_METRICS_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: C.docMetricsUnavailable,
  },
  GIT_STATUS_FAILED: { code: 'internal_error', detail: C.gitFailed },
  RUNTIME_NOT_HERE: { code: 'invalid_request', detail: C.unknownRuntime },
  COMMANDS_LIST_FAILED: { code: 'internal_error', detail: C.commandsFailed },
  COMMANDS_CHAT_NOT_FOUND: { code: 'session_not_found', detail: C.chatNotFound },
  COMMANDS_PERSON_ONLY: { code: 'person_only', detail: C.personCrossSite },
  TURNS_UNAVAILABLE: { code: 'temporarily_unavailable', detail: S.turnsNotReady },
  TASK_NOT_RUNNING: { code: 'task_not_running', detail: S.taskNotRunning },
  TASK_STOP_FAILED: { code: 'internal_error', detail: S.taskStopFailed },
  // A person's switches at this computer (`this-computer-switches.ts`), as the hand routes said them.
  LOAD_GATE_JOB_INVALID: { code: 'invalid_request', detail: 'That isn’t a waiting job’s id.' },
  LOAD_GATE_JOB_GONE: { code: 'not_found', detail: 'That job isn’t waiting anymore.' },
  LOAD_GATE_UNREACHABLE: {
    code: 'temporarily_unavailable',
    detail: 'Couldn’t reach the waiting jobs. Try again.',
  },
  SHELL_CHECK_NOT_OPEN: {
    code: 'conflict',
    detail: 'The check isn’t down, or a restart hasn’t been tried.',
  },
  MCP_CONFIG_NO_PATH: { code: 'invalid_request', detail: S.mcpConfigNoPath },
  MCP_CONFIG_NO_SUCH_RUNTIME: { code: 'invalid_request', detail: S.noRuntime },
  MCP_CONFIG_READ_FAILED: { code: 'internal_error', detail: S.mcpConfigFailed },
  // A chat's own reads (`chat-detail-capabilities.ts`).
  CHAT_ID_AMBIGUOUS: { code: 'conflict', detail: S.chatAmbiguous },
  CHAT_HISTORY_UNAVAILABLE: { code: 'temporarily_unavailable', detail: S.chatHistoryUnavailable },
  CHAT_OUTSIDE_BOUNDARY: { code: 'outside_boundary', detail: S.chatOutsideBoundary },
  // A shipped runtime is named, as the chain named it; any other gets the unnamed sentence.
  CHAT_RUNTIME_NOT_AVAILABLE: {
    code: 'runtime_not_available',
    detail: S.runtimeGoneUnnamed,
    alsoSays: SHIPPED_RUNTIMES.map(runtimeNotAvailableSentence),
  },
  LIMIT_HISTORY_FAILED: { code: 'internal_error', detail: S.limitHistoryFailed },
  // A key its service would not take (`runtime-setup/runtime-key-capabilities.ts`), which the
  // capability words itself; the service's sentence never goes in the log.
  RUNTIME_KEY_REFUSED: {
    code: 'invalid_request',
    detail: 'The key was not accepted.',
    carries: ['said'],
  },
  // Which Claude accounts work in which projects (`account-rules/account-rule-words.ts`).
  ...ACCOUNT_RULE_TOOL_REFUSALS,
  PROJECT_CREDITS_NO_CHAT: { code: 'session_not_found', detail: S.projectCreditsNoChat },
  PROJECT_CREDITS_NO_PROJECT: { code: 'conflict', detail: S.projectCreditsNoProject },
  PROJECT_CREDITS_FAILED: { code: 'internal_error', detail: S.projectCreditsFailed },
  // A chat a mini app started, still opening (`chat-read-capabilities.ts`): the start rides along.
  SESSION_START_PENDING: {
    code: 'session_start_pending',
    detail: 'This chat is still getting ready.',
    extensions: (payload) => {
      const members = StartPendingMembers.safeParse(payload);
      return members.success ? members.data : undefined;
    },
  },
};
