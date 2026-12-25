/** Wire the shared spin-off handler once for the capability and work queue. */
import {
  holdsCappedLaunch,
  reserveCappedLaunch,
} from '../../services/session/launch/launch-cap.js';
import { chatlessStartBirth } from '../../services/session/origin/chat-start-birth.js';
import { isOriginalChat } from '../../services/session/resolution/session-key-registry.js';
import { SPIN_OFF_ID } from '../../services/core/operator/agent-tools/prepare-spin-off.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { gateViewOf } from '../../services/core/capabilities/declarations/gate-action.js';
import { preGateRefusal } from '../../services/core/capabilities/pre-gate-refusals.js';
import type { CapabilityRegistry } from '../../services/core/capabilities/registry.js';
import { checkPrepared } from '../../services/conversations/chat-messages/spin-off/prepared-start-review.js';
import type {
  PreparedStartAgent,
  PreparedStartOwnerOptions,
} from '../../services/conversations/chat-messages/spin-off/prepared-start-owner.js';
import { bindSessionStart } from '../../services/conversations/chat-messages/spin-off/session-tools.js';
import type { StartServices } from '../../services/conversations/chat-messages/spin-off/start-services.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  permissionGateSources,
  resolveCallPermission,
} from '../../services/core/capabilities/permission-enforcement.js';
import { isKept } from '../../services/core/permissions/existing-chats-raise.js';
import {
  carriedHoldOf,
  lastTurnLevelOf,
  markedBoundOf,
} from '../../services/core/turn-power/turn-levels.js';
import {
  chatCarriesOutsideWords,
  chatReadSources,
  aliasClearedSpinOff,
  chatWasCleared,
  forgetClearedSpinOff,
  launcherOutsideSince,
  noteClearedSpinOff,
  recordSpinOffStart,
  recordMarkRefused,
  sendingChatHolds,
} from '../../services/core/turn-power/chat-outside-words.js';
import { carriedMarkReason } from '../../services/core/turn-power/mark-record/card-reason.js';
import { sourceName } from '../../services/conversations/chat-messages/spin-off/spin-off-clearing.js';
import { instructionFilesChangedSince } from '../../services/runtimes/shared/tools/cleared-file-reads.js';
import { checkClaudeLaunchAccount } from '../../services/runtimes/claude-code/launch-account-check.js';
import { recordSpinOffClear } from '../../services/core/turn-power/mark-record/mark-outcomes.js';
import { marksForTurn } from '../../services/core/turn-power/turn-marks.js';
import {
  forgetSpinOffLaunch,
  noteSpinOffLaunch,
} from '../../services/core/turn-power/mark-record/start-kind.js';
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
  // Only `startCarriesWords` reads it: what a spin-off carries, so a Record only read counts.
  chatReadOutsideWords: (...args) => chatCarriesOutsideWords(...args),
  recordMarkRefused: (...args) => recordMarkRefused(...args),
  sendingChatHolds: (...args) => sendingChatHolds(...args),
  marksForTurn: (...args) => marksForTurn(...args),
  noteSpinOffLaunch: (...args) => noteSpinOffLaunch(...args),
  noteClearedSpinOff: (...args) => noteClearedSpinOff(...args),
  aliasClearedSpinOff: (...args) => aliasClearedSpinOff(...args),
  recordSpinOffStart: (...args) => recordSpinOffStart(...args),
  launcherSourceNames: (chat) => [...new Set(chatReadSources(chat).map(sourceName))],
  launcherMarkReason: (chat) => carriedMarkReason(() => chatReadSources(chat)),
  launchInstructionsClean: (launcher, cwd, agentPath, claudeRoot) => {
    const since = launcherOutsideSince(launcher);
    return since !== undefined && !instructionFilesChangedSince(cwd, agentPath, since, claudeRoot);
  },
  launchClaudeRoot: async (runtime, cwd, accountHint) => {
    if (runtime !== 'claude-code') return undefined;
    try {
      // The launch ladder's own answer, as the turn will run it: the person's pick, the agent's
      // pinned account, then the defaults.
      const launch = await checkClaudeLaunchAccount({ cwd, hintId: accountHint });
      return launch.ok ? launch.root : null;
    } catch {
      return null;
    }
  },
  chatWasCleared: (...args) => chatWasCleared(...args),
  forgetClearedSpinOff: (...args) => forgetClearedSpinOff(...args),
  forgetSpinOffLaunch: (...args) => forgetSpinOffLaunch(...args),
  recordSpinOffClear: (...args) => recordSpinOffClear(...args),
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
export const { createSessionStartHandler } = bindSessionStart(startServices);

/** Keep the lease on the conversation side and read current computer facts synchronously. */
export const preparedComputer: PreparedStartOwnerOptions['computer'] = {
  original: isOriginalChat,
  birth: chatlessStartBirth,
  reserve: reserveCappedLaunch,
  holds: holdsCappedLaunch,
};

/** Re-evaluate the same action for the live agent. Never issue or consume another approval. */
export function recheckRegisteredSpinOff(
  registry: CapabilityRegistry,
  identityOf: (owner: PreparedStartAgent) => Promise<AgentIdentity | null>,
  deps: Parameters<typeof checkPrepared>[1]
): PreparedStartOwnerOptions['revalidate'] {
  const checkStart = checkPrepared(startServices, deps);
  return async (owner, start, review) => {
    const identity = await identityOf(owner);
    if (!identity || identity.inactive || identity.agentPath !== owner.path) return null;
    const action = gateViewOf(registry.get(SPIN_OFF_ID));
    if (!action || action.gateActionId !== 'session_start') return null;
    const input = action.input.parse({
      ...review.options,
      prompt: start.content,
      ...(start.seedContext ? { seedContext: start.seedContext } : {}),
    });
    if (
      registry.memberGateFor(SPIN_OFF_ID, input, { identity, agentIdentityPresented: true })
        ?.allowed === false ||
      preGateRefusal(action, input, { agentPath: owner.path })
    )
      return null;
    const checked = await checkStart(owner, start, review);
    if (!checked) return null;
    const permission = await resolveCallPermission({ action, input, identity });
    if (
      !permission ||
      permission.state === 'blocked' ||
      (permission.state === 'ask' && !review.byPerson)
    )
      return null;
    return checked;
  };
}
