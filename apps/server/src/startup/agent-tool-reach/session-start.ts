/** Wire the shared spin-off handler once for the capability and work queue. */
import { bindSessionStart } from '../../services/conversations/chat-messages/spin-off/session-tools.js';
import type { StartServices } from '../../services/conversations/chat-messages/spin-off/start-services.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { permissionGateSources } from '../../services/core/capabilities/permission-enforcement.js';
import { isKept } from '../../services/core/permissions/existing-chats-raise.js';
import {
  carriedHoldOf,
  lastTurnLevelOf,
  markedBoundOf,
} from '../../services/core/turn-power/turn-levels.js';
import {
  chatReadOutsideWords,
  sendingChatHolds,
} from '../../services/core/turn-power/chat-outside-words.js';
import { marksForTurn } from '../../services/core/turn-power/turn-marks.js';
import { isInsideRoomsDir } from '../../services/core/agent-identity/index.js';
import {
  creditsModelRefusal,
  sessionRunsOnCredits,
} from '../../services/core/cloud/credits-model-gate.js';
import { checkAccountLaunch } from '../../services/core/usage/account-ranking.js';
import { getAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import { resolveAccountRef } from '../../services/core/usage/runtime-accounts.js';
import {
  noteRoomTurnWords,
  forgetRoomTurnWords,
} from '../../services/core/turn-power/outside-words.js';
import { getStartWorkService } from '../../services/extensions/start-work.js';
import { scheduledOriginStamp } from '../../services/tasks/agent-mode/agent-mode-run-origin.js';

/** Read each service when the handler uses it, as a live module import would. */
export const startServices: StartServices = {
  get runtimeRegistry() {
    return runtimeRegistry;
  },
  permissionGateSources: (...args) => permissionGateSources(...args),
  isKept: (...args) => isKept(...args),
  carriedHoldOf: (...args) => carriedHoldOf(...args),
  lastTurnLevelOf: (...args) => lastTurnLevelOf(...args),
  markedBoundOf: (...args) => markedBoundOf(...args),
  chatReadOutsideWords: (...args) => chatReadOutsideWords(...args),
  sendingChatHolds: (...args) => sendingChatHolds(...args),
  marksForTurn: (...args) => marksForTurn(...args),
  isInsideRoomsDir: (...args) => isInsideRoomsDir(...args),
  creditsModelRefusal: (...args) => creditsModelRefusal(...args),
  sessionRunsOnCredits: (...args) => sessionRunsOnCredits(...args),
  get checkAccountLaunch() {
    return checkAccountLaunch;
  },
  getAccountUsageStore: (...args) => getAccountUsageStore(...args),
  resolveAccountRef: (...args) => resolveAccountRef(...args),
  noteRoomTurnWords: (...args) => noteRoomTurnWords(...args),
  forgetRoomTurnWords: (...args) => forgetRoomTurnWords(...args),
  getStartWorkService: (...args) => getStartWorkService(...args),
  scheduledOriginStamp: (...args) => scheduledOriginStamp(...args),
};

/** Make the same handler with the caller and account check chosen by the existing entry point. */
export const { createSessionStartHandler, chatlessCallerStop } = bindSessionStart(startServices);
