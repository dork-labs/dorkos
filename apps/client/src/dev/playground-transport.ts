import type { Transport } from '@dorkos/shared/transport';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { RemoteAccessReport } from '@dorkos/shared/types';
import {
  MOCK_ACCOUNT_USAGE,
  MOCK_CONTINUE_OPTIONS,
  MOCK_LIMIT_HISTORY,
} from './showcases/account-mock-data';
import {
  SAMPLE_FULL_DETAIL,
  SAMPLE_REQUEST_FIELDS,
  SAMPLE_REQUEST_TEXT_ID,
} from './showcases/marketplace-summary-samples';
import { PLAYGROUND_NO_WORK, playgroundChatTree } from './showcases/work-graph-mock-data';

/**
 * The remote access report the playground's "server" answers with (DOR-2086).
 * `null`, the default, reads as "managed access not offered", exactly like the
 * other methods' `null`. The Remote Access showcase poses a report here and
 * invalidates the query, so the surfaces receive it the way the app does.
 */
let playgroundRemoteReport: RemoteAccessReport | null = null;

/**
 * Pose the report the playground's server answers with next.
 *
 * @param report - The report, or `null` for "managed access not offered".
 */
export function setPlaygroundRemoteReport(report: RemoteAccessReport | null): void {
  playgroundRemoteReport = report;
}

/**
 * The one room `getRoom` answers for — everything the `AppTabStrip` showcase
 * needs to demo a channel tab reading "#general", the way the real
 * `/channels` header does ({@link roomDisplayTitle} in
 * `entities/room/lib/room-display.ts`).
 */
export const PLAYGROUND_ROOM: RoomWithRoster = {
  id: 'room-general',
  kind: 'channel',
  slug: 'general',
  title: 'general',
  topic: null,
  archived: false,
  ambientMaxEntries: 30,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActivityAt: '2026-01-01T00:00:00.000Z',
  reactionFrequents: [],
  viewerAuthorId: 'author-you',
  members: [],
} as unknown as RoomWithRoster;

/**
 * Runtime capabilities the playground answers `getCapabilities` with — a mirror of
 * the server's `CLAUDE_CODE_CAPABILITIES`, `CODEX_CAPABILITIES`, and
 * `OPENCODE_CAPABILITIES` (`apps/server/src/services/runtimes/<name>/runtime-constants.ts`).
 *
 * The one call in the transport that must not resolve `null`. Permission-mode labels
 * are declared by the runtime, so with no capabilities `PermissionModeItem` falls
 * back to its own built-in short names — `Bypass All` (10 characters) where Claude
 * Code's real descriptor says `Bypass permissions` (18). The status-line showcase
 * exists to show how much a measured width budget can hold, and a demo quietly
 * shaving ~50px off its widest value would be showing a line the app never draws.
 *
 * A copy can go stale: if a runtime renames a mode, this list is not updated for it.
 * What the showcases depend on is label *length*, so keep the longest ones in step.
 *
 * Exported because the props-only showcases read it directly: the runtime cards
 * are handed declared modes and a declared settings surface rather than fetching
 * them, and a fourth hand-written copy of each runtime's declaration is exactly
 * the drift this one exists to avoid.
 */
export const PLAYGROUND_CAPABILITIES: Record<string, RuntimeCapabilities> = {
  'claude-code': {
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
    wakesForLostBackgroundWork: true,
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
          stop: 'ask',
          asks: 'always',
          reach: 'edit',
          promise: 'Asks before it edits a file or runs a command.',
        },
        {
          id: 'dontAsk',
          label: 'Never ask',
          stop: 'ask',
          asks: 'always',
          reach: 'edit',
          promise: 'Reads in its own folder still run, whatever its rules say.',
        },
        {
          id: 'acceptEdits',
          label: 'Accept edits',
          stop: 'act',
          asks: 'when-risky',
          reach: 'edit',
          promise: 'Edits files on its own. Asks before it runs a command.',
        },
        {
          id: 'plan',
          label: 'Plan',
          stop: 'ask',
          asks: 'always',
          reach: 'read',
          promise: 'Reads and plans only. Nothing changes until you approve the plan.',
        },
        {
          id: 'bypassPermissions',
          label: 'Bypass permissions',
          stop: 'autonomy',
          asks: 'never',
          reach: 'everything',
          promise:
            'Edits files and runs commands on its own, including outside this project. It will not stop to ask you.',
        },
        {
          id: 'auto',
          label: 'Auto',
          stop: 'act',
          asks: 'when-risky',
          reach: 'edit',
          promise:
            'Edits files on its own and weighs each command, asking you about the risky ones.',
        },
      ],
    },
    commandIntents: { compact: { supported: true } },
    // The real claude-code declaration — phase-2 settings showcases render off
    // this transport, so a filler here would show a screen the app never draws.
    settings: {
      configSection: 'claudeCode',
      supportsEffort: true,
      sections: [{ kind: 'claude-accounts' }],
    },
    features: {},
  },
  codex: {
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
    logBackedHistory: true,
    permissionModes: {
      supported: true,
      default: 'default',
      values: [
        {
          id: 'default',
          label: 'Read only',
          stop: 'ask',
          asks: 'never',
          reach: 'read',
          promise:
            'Codex can read files but not change them. Asking it to make a change gets a no, not a prompt.',
          native: 'read-only',
        },
        {
          id: 'acceptEdits',
          label: 'Workspace write',
          stop: 'act',
          asks: 'never',
          reach: 'workspace',
          promise:
            'Codex can read anything on your computer, and change files and run commands in this project and in temporary folders. It cannot stop to ask you first.',
          native: 'workspace-write',
        },
        {
          id: 'bypassPermissions',
          label: 'Full access',
          stop: 'autonomy',
          asks: 'never',
          reach: 'everything',
          promise:
            'Codex can change anything on your computer, network included. It cannot stop to ask you first.',
          native: 'danger-full-access',
        },
      ],
    },
    commandIntents: { compact: { supported: false } },
    settings: { configSection: 'codex', supportsEffort: true, sections: [] },
    features: {},
  },
  opencode: {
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
    logBackedHistory: true,
    permissionModes: {
      supported: true,
      default: 'default',
      values: [
        {
          id: 'default',
          label: 'Default',
          stop: 'ask',
          asks: 'always',
          reach: 'edit',
          promise: 'Asks before it edits a file or runs a command.',
        },
        {
          id: 'acceptEdits',
          label: 'Accept edits',
          stop: 'act',
          asks: 'when-risky',
          reach: 'edit',
          promise: 'Edits files on its own. Asks before it runs a command.',
        },
        {
          id: 'bypassPermissions',
          label: 'Bypass permissions',
          stop: 'autonomy',
          asks: 'never',
          reach: 'everything',
          promise:
            'Edits files and runs commands on its own, including outside this project. It will not stop to ask you.',
        },
      ],
    },
    commandIntents: { compact: { supported: true } },
    settings: {
      configSection: 'opencode',
      supportsEffort: false,
      sections: [{ kind: 'opencode-power-source' }],
    },
    features: {},
  },
};

/**
 * Proxy-based mock Transport for the dev playground.
 *
 * Every method resolves with `null` — the safest default for TanStack Query hooks
 * that may expect arrays, objects, or other shapes. TanStack Query rejects
 * `undefined` (it uses it internally for "no data yet"), but `null` is valid data
 * that still short-circuits optional chaining (`null?.field === undefined`).
 *
 * `getCapabilities` is the one exception: see {@link PLAYGROUND_CAPABILITIES}.
 *
 * Unlike `createMockTransport` from test-utils, this has no dependency on
 * `vi.fn()` and works at runtime.
 */
export function createPlaygroundTransport(): Transport {
  return new Proxy({} as Transport, {
    get: (_target, prop) => {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'getCapabilities') {
        return async () => ({
          capabilities: PLAYGROUND_CAPABILITIES,
          defaultRuntime: 'claude-code',
        });
      }
      // The second call that must not resolve `null`. The inbox bell is part of
      // `OneBar`'s fixed cluster, so it is on screen in every bar showcase — and
      // its infinite query reads `nextCursor` off the page it is handed, which
      // threw on `null` and turned every bar into a red error card. An empty
      // page is the honest answer for a playground with no server: a quiet bell.
      // The community list also mounts in Messaging; no server means no connections.
      if (prop === 'listCommunityConnections') return async () => [];
      // A Marketplace summary card's link opens a sheet of text; the sample
      // high-risk action draws its request in parts.
      if (prop === 'getApprovalFullDetail') {
        return async (approvalId: string) =>
          approvalId === SAMPLE_REQUEST_TEXT_ID
            ? { kind: 'fields', fields: SAMPLE_REQUEST_FIELDS }
            : { kind: 'text', text: SAMPLE_FULL_DETAIL };
      }
      // Re-seat: an agent that has answered, with one other account to move to.
      if (prop === 'getRoomReseatOptions') {
        return async () => ({
          current: { id: 'claude4', label: 'Claude4' },
          accounts: [
            { id: 'claude3', label: 'Claude3', color: '#64748b', eligible: true, reason: '' },
          ],
          seated: true,
        });
      }
      // "Ask less next time" on a card reads how to take its change back off the save's answer.
      if (prop === 'addTrustedSource') {
        return async () => ({ trustedSources: [], eventId: 'sample-event' });
      }
      if (prop === 'setAgentOutsideText') {
        return async () => ({ changes: [{ before: 'ask', after: 'off' }] });
      }
      // The work graph's reads are pages, which `null` is not: the chat
      // header's pull request chip reads `items` off every page it is handed.
      if (prop === 'getChatTree') return async (chatId: string) => playgroundChatTree(chatId);
      if (prop === 'getChatWork' || prop === 'getAgentWork') return async () => PLAYGROUND_NO_WORK;
      if (prop === 'listNotifications') {
        return async () => ({ notifications: [], nextCursor: null, unreadCount: 0 });
      }
      // The third pair. Remote access is a switch the playground can actually
      // flip (the Remote Access showcase), and `null` is not a start result —
      // the shared model reads `result.url` off it and would turn a working
      // demo into a red failure state. A made-up address is the honest answer
      // for a playground with no server, and stopping simply succeeds.
      if (prop === 'startTunnel') {
        return async () => ({ url: 'https://calm-otter.ngrok.app' });
      }
      if (prop === 'stopTunnel') {
        return async () => undefined;
      }
      if (prop === 'getRemoteAccessReport') {
        return async () => playgroundRemoteReport;
      }
      // Network access is a switch the playground can flip too; `null` is not a
      // status, and the card reads its addresses off one.
      if (prop === 'getLanAccess' || prop === 'setLanAccess') {
        return async (enabled?: boolean) => ({
          enabled: enabled ?? false,
          listening: enabled ?? false,
          supported: true,
          setByEnvironment: null,
          port: 4242,
          localName: 'studio.local',
          addresses: ['192.168.1.20'],
          error: null,
        });
      }
      // One named room, so the `AppTabStrip` showcase can demo a channel tab
      // reading "#general" the way the real header does — every other id
      // still falls through to the `null` default below, the honest answer
      // for a playground with no server.
      if (prop === 'getRoom') {
        return async (roomId: string) => (roomId === PLAYGROUND_ROOM.id ? PLAYGROUND_ROOM : null);
      }
      // A room's files answer with a LISTING, and `null` is not one —
      // the room panel's Files section would map over it and turn the whole
      // sheet showcase into an error card. "This room has no files of its own"
      // is both the honest default and what nearly every room really says, so
      // the section shows nothing, which is what it does in the app.
      if (
        prop === 'readRoomFiles' ||
        prop === 'readRoomFileContent' ||
        prop === 'readRoomRepoStatus' ||
        prop === 'saveRoomFile' ||
        prop === 'uploadRoomFiles' ||
        prop === 'moveRoomFile' ||
        prop === 'deleteRoomFile' ||
        prop === 'saveAttachmentToRoomFiles' ||
        prop === 'repairRoomMain' ||
        prop === 'mergeRoomMain' ||
        prop === 'readRoomCanvasDiff' ||
        prop === 'writeRoomCanvasDiff'
      ) {
        return async () => {
          throw Object.assign(new Error('This room does not have files of its own.'), {
            code: 'room_has_no_repo',
            status: 409,
          });
        };
      }
      // Account usage and the carry-over routes (spec `claude-account-ui` §13):
      // the reads answer from fixtures so account surfaces show real states,
      // and the writes succeed without effect.
      if (prop === 'getAccountUsage') {
        return async (runtime: string) => ({
          accounts: MOCK_ACCOUNT_USAGE.filter((usage) => usage.runtime === runtime),
        });
      }
      if (prop === 'getContinueOptions') return async () => MOCK_CONTINUE_OPTIONS;
      if (prop === 'getLimitHistory') {
        return async (sessionId: string) => ({
          entries: MOCK_LIMIT_HISTORY.filter((entry) => entry.sessionId === sessionId),
        });
      }
      if (prop === 'continueSession') return async () => ({});
      // No other runtime to continue a chat on, and no chat continues another.
      if (prop === 'getRuntimeMoveTargets') return async () => [];
      if (prop === 'getChatLinks') return async () => ({});
      if (prop === 'waitForReset' || prop === 'cancelAutoContinue') {
        return async () => undefined;
      }
      // Found account folders (spec `claude-account-ui` §6.9): none, so the
      // accounts showcases keep their own states; the FoundAccountsGroup
      // showcase injects its folders directly.
      if (prop === 'getFoundClaudeFolders') return async () => ({ folders: [] });
      if (prop === 'dismissFoundClaudeFolder') return async () => undefined;
      // Account rules (spec `flow-multiproject` §8.6): no projects and no
      // rules, so every account in the showcases reads as allowed.
      if (
        prop === 'getAccountEligibility' ||
        prop === 'setProjectAccounts' ||
        prop === 'keepCreditsOutOfProject'
      ) {
        return async () => ({ project: null, allow: null, accounts: [] });
      }
      if (prop === 'setAccountOnlyProjects') return async () => ({ onlyProjects: null });
      if (prop === 'setAccountNoAutoMove') {
        return async (_id: string, noAutoMove: boolean) => ({ noAutoMove });
      }
      if (prop === 'setAccountAgentsMayPick') {
        return async (_id: string, agentsMayPick: boolean) => ({ agentsMayPick });
      }
      // No run waits for an account; the sign-in showcase injects its own waits.
      if (prop === 'getAccountWaits') return async () => ({ accounts: [] });
      // The DorkOS model form (the first run's "Other service" row) reads what
      // is saved before it draws; nothing saved and no credits is the honest
      // answer, and `null` is neither.
      if (prop === 'getDoeInference') return async () => ({ inference: null, hasKey: false });
      if (prop === 'getDoeCreditsModels') return async () => ({ endpoint: null, models: [] });
      // Resolve with null — safe for hooks expecting arrays, objects, or primitives
      return async () => null;
    },
  });
}
