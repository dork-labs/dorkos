/**
 * Every path into a remote turn passes the home (spec `space-computer-contract`
 * §5.3, W12; the architect and Security on W12 PR 1).
 *
 * The home keeps a remote run's teammate marks from the run's own origin and
 * takes only the outsider mark from the computer. That is sound only while every
 * input that reaches a turn on another computer is sent by the home, which
 * built it from what passed its own gate and queue. So each agent-computer
 * feature is filed here: which way it goes, and, for one the home sends, whether
 * it delivers input into a turn. A feature added later fails this test until
 * someone files it; one that delivers turn input without passing the home must
 * OR the computer's teammate marks back in before it may be filed.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_COMPUTER_FEATURES, type AgentComputerFeature } from '../features.js';

/** How one feature moves, as far as a turn's input goes. */
type Path =
  /** The computer sends it to the home (a call or a report): no input into a turn. */
  | { readonly from: 'computer' }
  /** The home sends it, and it carries no input into a turn (control, reads, ids). */
  | { readonly from: 'home'; readonly intoTurn: false }
  /** The home sends it and it delivers input into a turn: built by the home, after its gate. */
  | {
      readonly from: 'home';
      readonly intoTurn: true;
      readonly passesHome: true;
      readonly why: string;
    };

const COMPUTER: Path = { from: 'computer' };
const CONTROL: Path = { from: 'home', intoTurn: false };

/** Every agent-computer feature, filed. */
const PATHS: Record<AgentComputerFeature, Path> = {
  'agents.sync': {
    from: 'home',
    intoTurn: true,
    passesHome: true,
    why: 'identity files the home holds for its own agent, sent by the home',
  },
  'agents.sync.facts': CONTROL,
  'agents.sync.launch': CONTROL,
  'call.cancel': CONTROL,
  'turn.start': {
    from: 'home',
    intoTurn: true,
    passesHome: true,
    why: 'the start request the home built from its own queue and run record',
  },
  'turn.start.run': {
    from: 'home',
    intoTurn: true,
    passesHome: true,
    why: 'the whole start request, as the home admitted it',
  },
  'turn.stop': CONTROL,
  'turn.answer': {
    from: 'home',
    intoTurn: true,
    passesHome: true,
    why: 'a person’s answer the home took after its own proof of that person',
  },
  'sessions.end': CONTROL,
  'rules.copy': CONTROL,
  'runner.lease': CONTROL,
  'tools.list': COMPUTER,
  'tools.list.exposure': COMPUTER,
  'tools.call': COMPUTER,
  'tools.call.run': COMPUTER,
  'tools.call.marks': COMPUTER,
  'tools.call.facts': COMPUTER,
  'tools.call.images': COMPUTER,
  'kit.call': {
    from: 'home',
    intoTurn: true,
    passesHome: true,
    why: 'a kit call the home sends after its own gate allowed it (W13 re-files it if not)',
  },
  'computer.status': COMPUTER,
  'computer.status.runs': COMPUTER,
  'computer.status.refusals': COMPUTER,
  'run.fact': COMPUTER,
  'records.put': COMPUTER,
  'records.turn_held': COMPUTER,
  'asks.raise': COMPUTER,
  'agent.pause': CONTROL,
  'config.changed': CONTROL,
  'session.list': CONTROL,
  'session.get': CONTROL,
  'session.history': CONTROL,
  'session.snapshot': CONTROL,
  'session.tasks': CONTROL,
  'session.etag': CONTROL,
  'session.last-ids': CONTROL,
  'session.read-from': CONTROL,
  'session.fork': CONTROL,
  'sessions.watch': CONTROL,
  'runtime.describe': CONTROL,
  'runtime.models': CONTROL,
  'runtime.subagents': CONTROL,
  'runtime.commands': CONTROL,
  'runtime.dependencies': CONTROL,
};

describe('paths into a remote turn', () => {
  it('files every agent-computer feature', () => {
    expect(Object.keys(PATHS).sort()).toEqual([...AGENT_COMPUTER_FEATURES].sort());
  });

  it('lets turn input reach another computer only through the home', () => {
    const intoTurn = Object.entries(PATHS).filter(
      ([, path]) => path.from === 'home' && path.intoTurn
    );
    expect(intoTurn.map(([feature]) => feature).sort()).toEqual(
      ['agents.sync', 'kit.call', 'turn.answer', 'turn.start', 'turn.start.run'].sort()
    );
    for (const [, path] of intoTurn) {
      expect(path).toMatchObject({ passesHome: true });
    }
  });
});
