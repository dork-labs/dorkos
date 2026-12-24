/**
 * The turn port's closed lists: why a start is refused (`specs/turns-survive-restarts`
 * §3.1), and the facts a run records, with what each one may carry.
 */
import { describe, expect, it } from 'vitest';
import { RefusalReasonSchema, RunFactSchema } from '../turn-port.js';
import { AGENT, RUN, SESSION } from './turn-port-samples.fixture.js';

describe('refusals', () => {
  it('are the closed list the spec names, each with its row (§3.1)', () => {
    expect(RefusalReasonSchema.options).toEqual([
      'already_held',
      'chat_busy',
      'agent_paused',
      'invalid_agent_path',
      'unknown_runtime',
      'room_session_moved',
      'desk_not_own',
      'account_not_allowed',
      'runtime_mismatch',
      'package_command_unavailable',
      'chat_moved',
      'account_out',
      // A watcher's wake only (`specs/one-wake-and-watchers` §5.3, §14.1).
      'chat_not_found',
      'chat_not_reachable',
      // Another computer's (`specs/space-computer-contract` §5.2, §17.1 item 3).
      'rules_missing',
      'not_this_computer',
    ]);
  });
});

describe('facts', () => {
  it('are the nine the specs name (`bound` from computer-side-starts-alone C10-2, `usage` from DOR-5015)', () => {
    const kinds = RunFactSchema.options.map((option) => option.shape.kind.value);
    expect(kinds).toEqual([
      'accepted',
      'started',
      'bound',
      'usage',
      'delivered',
      'waiting_on_person',
      'resumed_from_person',
      'background_work',
      'ended',
    ]);
  });

  describe('a stopped ending needs proof the turn ended (ADR 260823-021312)', () => {
    const stopped = { kind: 'ended', runId: RUN, ending: 'stopped' } as const;
    type Outcome = 'acked' | 'closed' | 'not-running' | 'unconfirmed' | 'failed';
    const receipt = (outcome: Outcome) => ({ outcome, runtime: 'claude-code' });

    it('accepts a receipt whose stop ended the turn', () => {
      for (const outcome of ['acked', 'closed'] as const) {
        expect(RunFactSchema.safeParse({ ...stopped, receipt: receipt(outcome) }).success).toBe(
          true
        );
      }
    });

    it('refuses not-running alone: the turn had already finished on its own', () => {
      expect(RunFactSchema.safeParse({ ...stopped, receipt: receipt('not-running') }).success).toBe(
        false
      );
    });

    it("accepts an unconfirmed receipt with the runtime's own interrupt", () => {
      expect(
        RunFactSchema.safeParse({ ...stopped, receipt: receipt('unconfirmed'), interrupted: true })
          .success
      ).toBe(true);
      expect(RunFactSchema.safeParse({ ...stopped, interrupted: true }).success).toBe(true);
    });

    it('refuses an unconfirmed receipt alone, or no proof at all', () => {
      expect(RunFactSchema.safeParse({ ...stopped, receipt: receipt('unconfirmed') }).success).toBe(
        false
      );
      expect(RunFactSchema.safeParse(stopped).success).toBe(false);
    });

    it('never makes stopped from a failed receipt', () => {
      expect(RunFactSchema.safeParse({ ...stopped, receipt: receipt('failed') }).success).toBe(
        false
      );
      expect(
        RunFactSchema.safeParse({ ...stopped, receipt: receipt('failed'), interrupted: true })
          .success
      ).toBe(false);
    });

    it('keeps an unconfirmed request on a turn that ended on its own', () => {
      const completed = {
        kind: 'ended',
        runId: RUN,
        ending: 'completed',
        stopRequest: { outcome: 'unconfirmed' },
      } as const;
      expect(RunFactSchema.parse(JSON.parse(JSON.stringify(completed)))).toEqual(completed);
      expect(
        RunFactSchema.safeParse({ ...completed, receipt: receipt('unconfirmed') }).success
      ).toBe(false);
      expect(RunFactSchema.safeParse({ ...completed, interrupted: true }).success).toBe(false);
    });
  });

  it('names who stopped it only on a stopped ending, as a dork: reference', () => {
    const stopped = {
      kind: 'ended',
      runId: RUN,
      ending: 'stopped',
      receipt: { outcome: 'acked', runtime: 'claude-code' },
    } as const;
    const withStopper = { ...stopped, stoppedBy: `dork:agent:${AGENT}` };
    expect(RunFactSchema.parse(JSON.parse(JSON.stringify(withStopper)))).toEqual(withStopper);
    expect(RunFactSchema.safeParse({ ...stopped, stoppedBy: 'person-1' }).success).toBe(false);
    expect(
      RunFactSchema.safeParse({
        kind: 'ended',
        runId: RUN,
        ending: 'completed',
        stoppedBy: `dork:agent:${AGENT}`,
      }).success
    ).toBe(false);
  });

  it('a joined run is never the run being started', () => {
    expect(
      RunFactSchema.safeParse({ kind: 'accepted', runId: RUN, joinedRunId: RUN }).success
    ).toBe(false);
  });

  it('a runtime-opened turn is accepted with or without its agent', () => {
    const opened = {
      kind: 'started',
      runId: RUN,
      sessionId: SESSION,
      openedBy: 'runtime',
      runtime: 'claude-code',
      runtimeTurnRef: 7,
    } as const;
    expect(RunFactSchema.safeParse(opened).success).toBe(true);
    expect(RunFactSchema.safeParse({ ...opened, agentId: AGENT }).success).toBe(true);
    expect(RunFactSchema.safeParse({ ...opened, agentId: 'not-a-ulid' }).success).toBe(false);
    expect(RunFactSchema.safeParse({ ...opened, openedBy: 'caller' }).success).toBe(true);
  });

  it("only a refused ending carries the runtime's words", () => {
    expect(
      RunFactSchema.safeParse({ kind: 'ended', runId: RUN, ending: 'failed', refusal: 'No.' })
        .success
    ).toBe(false);
  });
});
