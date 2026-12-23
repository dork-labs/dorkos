/** Live dependencies from other domains, supplied by startup to the shared chat start. */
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
  /** Where a chat's words came from, as keys and hosts (never what was read), for a card. */
  launcherSourceKeys: (chat: string) => string[];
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
