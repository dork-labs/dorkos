/**
 * How the heartbeats read a beat's mark and record a raise a mark kept from going where it was
 * meant to (spec `fewer-asks` §8.2.1), handed to them here so
 * `services/heartbeats` imports no turn-power code.
 *
 * @module startup/steps/capability-wiring/heartbeat-turn-marks
 */
import {
  keptGateHolds,
  recordMarkRefused,
} from '../../../services/core/turn-power/outsider-turn.js';
import { recordCallerReadChats } from '../../../services/core/capabilities/mark-caller-turn.js';
import { noteBeatStartSources } from '../../../services/core/turn-power/mark-record/start-kind.js';
import { primaryOf } from '../../../services/session/resolution/session-key-registry.js';
import type { HeartbeatsWiringDeps } from '../../../services/heartbeats/heartbeats-wiring.js';

/** The mark reader and refusal record the heartbeats wiring takes. */
export const heartbeatTurnMarks: HeartbeatsWiringDeps['turnMarks'] = {
  // A room raise into a room with anyone outside the team is an outside send, which the "Outside
  // text" switch never lifts (fewer asks D9): a read it let through counts as marked here.
  readOutsideWords: keptGateHolds,
  refused: (turn, held) =>
    held
      ? recordMarkRefused(
          turn,
          'heartbeat.outbox',
          held.rung === 'note' ? 'beat-note' : 'room-raise',
          'refused'
        )
      : recordMarkRefused(turn, 'heartbeat.end_beat', 'room-raise', 'refused'),
  beatStartSources: (sessionId, sources) => noteBeatStartSources(primaryOf(sessionId), sources),
  recordReadChats: recordCallerReadChats,
};
