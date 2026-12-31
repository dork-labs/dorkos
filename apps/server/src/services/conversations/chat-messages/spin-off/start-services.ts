/** Live dependencies from other domains, supplied by startup to the shared chat start. */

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
  /** The mode a chat about to start runs at. */
  newChatMode: typeof import('../../../core/turn-power/new-chat-mode.js').newChatMode;
  markedBoundOf: typeof import('../../../core/turn-power/chat-row/chat-key-limit.js').markedBoundOf;
  chatReadOutsideWords: typeof import('../../../core/turn-power/chat-outside-words.js').chatReadOutsideWords;
  /** Record a start the calling turn's mark refused (spec `fewer-asks` §5.3); none in a test. */
  recordMarkRefused?: typeof import('../../../core/turn-power/chat-outside-words.js').recordMarkRefused;
  sendingChatHolds: typeof import('../../../core/turn-power/chat-outside-words.js').sendingChatHolds;
  marksForTurn: typeof import('../../../core/turn-power/turn-marks.js').marksForTurn;
  /** Note a launch whose start only its launcher's mark marks, for its `start` row. */
  noteSpinOffLaunch: typeof import('../../../core/turn-power/mark-record/start-kind.js').noteSpinOffLaunch;
  /** Write how a launch starts on its chat's row, once; `false` when it is not on the record. */
  recordSpinOffStart: typeof import('../../../core/turn-power/chat-outside-words.js').recordSpinOffStart;
  /** Copy a chat's saved record of where it took outside words from to a chat it starts. */
  carryEverOutside: typeof import('../../../core/turn-power/chat-outside-words.js').carryEverOutside;
  /** Whether a chat started cleared of its launcher's mark (or its record cannot be read). */
  chatWasCleared: typeof import('../../../core/turn-power/chat-outside-words.js').chatWasCleared;
  /** Forget a launch's start note, for a launch that never started. */
  forgetSpinOffLaunch: typeof import('../../../core/turn-power/mark-record/start-kind.js').forgetSpinOffLaunch;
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
