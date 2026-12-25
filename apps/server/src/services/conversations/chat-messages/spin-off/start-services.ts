/** Live dependencies from other domains, supplied by startup to the shared chat start. */
import type { ApprovalMarkReason } from '@dorkos/shared/approval-schemas';

/** What a chat start asks of the other domains, each read when it is used. */
export interface StartServices {
  runtimeRegistry: Pick<
    typeof import('../../../core/runtime-registry.js').runtimeRegistry,
    'has' | 'get' | 'getSessionSettings' | 'saveSessionSettings' | 'discardSessionSettings'
  >;
  permissionGateSources: typeof import('../../../core/capabilities/permission-enforcement.js').permissionGateSources;
  isKept: typeof import('../../../core/permissions/existing-chats-raise.js').isKept;
  carriedHoldOf: typeof import('../../../core/turn-power/turn-levels.js').carriedHoldOf;
  lastTurnLevelOf: typeof import('../../../core/turn-power/turn-levels.js').lastTurnLevelOf;
  markedBoundOf: typeof import('../../../core/turn-power/turn-levels.js').markedBoundOf;
  chatReadOutsideWords: typeof import('../../../core/turn-power/chat-outside-words.js').chatReadOutsideWords;
  /** Record a start the calling turn's mark refused (spec `fewer-asks` §5.3); none in a test. */
  recordMarkRefused?: typeof import('../../../core/turn-power/chat-outside-words.js').recordMarkRefused;
  sendingChatHolds: typeof import('../../../core/turn-power/chat-outside-words.js').sendingChatHolds;
  marksForTurn: typeof import('../../../core/turn-power/turn-marks.js').marksForTurn;
  /** Note a launch whose start only its launcher's mark marks, for its `start` row. */
  noteSpinOffLaunch: typeof import('../../../core/turn-power/mark-record/start-kind.js').noteSpinOffLaunch;
  /** Note a launch a person's yes cleared of its launcher's carried mark, for its file reads. */
  noteClearedSpinOff: typeof import('../../../core/turn-power/chat-outside-words.js').noteClearedSpinOff;
  /** Write how a launch starts on its chat's row, once; `false` when it is not on the record. */
  recordSpinOffStart: typeof import('../../../core/turn-power/chat-outside-words.js').recordSpinOffStart;
  /** Keep a cleared launch cleared under the id it settled on, durably. */
  aliasClearedSpinOff: typeof import('../../../core/turn-power/chat-outside-words.js').aliasClearedSpinOff;
  /** Where a chat's words came from, by name (an app, a host; never what was read), for a card. */
  launcherSourceNames: (chat: string) => string[];
  /** Why the card asks: where the launching chat's words came from (spec `fewer-asks` §8.4). */
  launcherMarkReason: (chat: string) => ApprovalMarkReason;
  /**
   * Whether no file a runtime loads on its own changed since the launcher took outside words,
   * the Claude config folder the launch runs on included when it runs on Claude Code.
   */
  launchInstructionsClean: (
    launcher: string,
    cwd: string,
    agentPath: string,
    claudeRoot: string | undefined
  ) => boolean;
  /**
   * The Claude config folder a launch would run on: `undefined` for another runtime, and `null`
   * when it cannot be told (then a person's yes is void).
   */
  launchClaudeRoot: (
    runtime: string,
    cwd: string,
    accountHint: string | undefined
  ) => Promise<string | null | undefined>;
  /** Whether a chat started cleared of its launcher's mark (or its record cannot be read). */
  chatWasCleared: typeof import('../../../core/turn-power/chat-outside-words.js').chatWasCleared;
  /** Forget a launch's cleared state, for a launch that never started. */
  forgetClearedSpinOff: typeof import('../../../core/turn-power/chat-outside-words.js').forgetClearedSpinOff;
  /** Forget a launch's start note, for a launch that never started. */
  forgetSpinOffLaunch: typeof import('../../../core/turn-power/mark-record/start-kind.js').forgetSpinOffLaunch;
  /** Write the one audit row a spin-off's card leaves, once its start is known. */
  recordSpinOffClear: typeof import('../../../core/turn-power/mark-record/mark-outcomes.js').recordSpinOffClear;
  isInsideRoomsDir: typeof import('../../../core/agent-identity/index.js').isInsideRoomsDir;
  creditsModelRefusal: typeof import('../../../core/cloud/credits-model-gate.js').creditsModelRefusal;
  sessionRunsOnCredits: typeof import('../../../core/cloud/credits-model-gate.js').sessionRunsOnCredits;
  checkAccountLaunch: typeof import('../../../core/usage/account-ranking.js').checkAccountLaunch;
  getAccountUsageStore: typeof import('../../../core/usage/current-usage-store.js').getAccountUsageStore;
  resolveAccountRef: typeof import('../../../core/usage/runtime-accounts.js').resolveAccountRef;
  noteRoomTurnWords: typeof import('../../../core/turn-power/outside-words.js').noteRoomTurnWords;
  forgetRoomTurnWords: typeof import('../../../core/turn-power/outside-words.js').forgetRoomTurnWords;
  getStartWorkService: typeof import('../../../extensions/start-work.js').getStartWorkService;
  scheduledOriginStamp: typeof import('../../../tasks/agent-mode/agent-mode-run-origin.js').scheduledOriginStamp;
}
