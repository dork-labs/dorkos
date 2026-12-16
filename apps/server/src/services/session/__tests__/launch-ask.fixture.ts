/**
 * The computer's `launchFacts` read, with the place resolver's seams replaced:
 * what a test passes where boot recovery asks the computer (spec
 * `turns-survive-restarts` §3.4.1, T17c).
 */
import type { LaunchFacts, LaunchFactsQuestion } from '@dorkos/shared/turn-launch-facts';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import type { ResolveChatPlaceDeps } from '../launch/resolve-chat-place.js';
import { answerLaunchFacts } from '../turn-port/launch-reads.js';

/**
 * @param placeDeps - Seams for place resolution.
 * @param roomSessionPlace - The room port the computer reads, when a test has one.
 */
export function askWith(
  placeDeps: Partial<ResolveChatPlaceDeps> = {},
  roomSessionPlace?: RoomSessionPlacePort
): (question: LaunchFactsQuestion) => Promise<LaunchFacts> {
  return (question) =>
    answerLaunchFacts(question, {
      registry: runtimeRegistry,
      roomSessionPlace: () => roomSessionPlace,
      placeDeps,
    });
}
