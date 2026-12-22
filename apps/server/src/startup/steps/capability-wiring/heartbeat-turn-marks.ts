/**
 * How the heartbeats read a beat's mark and record a raise a mark kept from going where it was
 * meant to (spec `fewer-asks` §8.2.1), handed to them here so
 * `services/heartbeats` imports no turn-power code.
 *
 * @module startup/steps/capability-wiring/heartbeat-turn-marks
 */
import {
  recordMarkRefused,
  turnReadOutsideWords,
} from '../../../services/core/turn-power/outsider-turn.js';
import { noteBeatStartSources } from '../../../services/core/turn-power/mark-record/beat-start-sources.js';
import { primaryOf } from '../../../services/session/resolution/session-key-registry.js';
import type { MarkedRaisePort } from '../../../services/heartbeats/raises/marked-room-raises.js';

/** The mark reader and refusal record the heartbeats wiring takes. */
export const heartbeatTurnMarks: Pick<
  MarkedRaisePort,
  'readOutsideWords' | 'refused' | 'beatStartSources'
> = {
  readOutsideWords: turnReadOutsideWords,
  refused: (turn, held) =>
    held
      ? recordMarkRefused(
          turn,
          'heartbeat.outbox',
          held.rung === 'note' ? 'beat-note' : 'room-raise',
          held.outcome
        )
      : recordMarkRefused(turn, 'heartbeat.end_beat', 'room-raise', 'refused'),
  beatStartSources: (sessionId, sources) => noteBeatStartSources(primaryOf(sessionId), sources),
};
