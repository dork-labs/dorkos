/**
 * The message dispatcher is the ONLY place a person-initiated turn is started
 * (spec `persistent-session-runtime` §3.4, acceptance criterion 5).
 *
 * ## Why a grep, and why this is a test rather than a claim
 *
 * The dispatcher's guarantees — one decision about whether a session is free,
 * one queue, one gate on an open permission ask — are only true for callers that
 * go through it. A caller that reaches `runtime.sendMessage` on its own keeps
 * the race the dispatcher exists to remove, and it does so silently: nothing
 * fails, nothing logs, the session just occasionally gets two writers. That is
 * exactly the class of regression a review cannot catch by reading a diff,
 * because the offending line looks like every other line that was there before.
 *
 * So the audit is executable. It has the same shape as the other guard in this
 * repo that protects a rule with no behavior left to assert against
 * (`__tests__/no-auto-approve-env-var.test.ts`): `git grep` over the working
 * tree, tracked and untracked, with an explicit allow-list every entry of which
 * carries its reason.
 *
 * ## Scope
 *
 * `apps/server/src` — where every cockpit, room, task, embedded and mesh
 * trigger lives. `packages/relay` is outside it, because a grep cannot tell
 * which `AgentRuntimeLike` its handlers are handed: on this server every one is
 * a port-backed stand-in (`services/relay/relay-turns/port-runtime.ts`, spec
 * `turns-survive-restarts` T13), so a relay turn reaches the runtime only
 * through the dispatcher. `relay-turns-through-port.test.ts` proves that by
 * behaviour instead.
 *
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root, resolved from this file rather than from the cwd. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..');

/** The tree every person-initiated turn is started from. */
const SCOPE = 'apps/server/src';

/**
 * Files allowed to reach a runtime's turn-starting methods, each with the
 * reason it is not an ingress.
 *
 * Every entry here is a hole, so each one has to be justified rather than
 * merely listed. A new entry needs the same standard: it is not a place a
 * person's message enters the system.
 */
const ALLOWED = new Map<string, string>([
  [
    'apps/server/src/__tests__/setup/turn-rules-wiring.ts',
    'Test wiring, never shipped: it forwards a test’s own send with a made-up run id, ' +
      'outside the registration seam, as the dispatcher’s run record would give it.',
  ],
  [
    'apps/server/src/services/session/message-dispatcher.ts',
    'The single ingress itself — this is the one place the calls belong.',
  ],
  [
    'apps/server/src/services/session/message-dispatcher/turn-deps.ts',
    'The dispatcher-owned turn port. Only message-dispatcher.ts registers this ' +
      'builder; it forwards the launcher’s already-gated call to the resolved ' +
      'runtime, and is not an independent ingress.',
  ],
  [
    'apps/server/src/services/session/trigger-turn.ts',
    'The dispatcher’s launcher. It never resolves a runtime; it calls the narrow ' +
      'port the dispatcher hands it (`deps.sendMessage`), which is the same thing ' +
      'as being called BY the dispatcher.',
  ],
  [
    'apps/server/src/services/session/trigger-command-intent.ts',
    'The command-intent half of the same launcher, on the same terms.',
  ],
  [
    'apps/server/src/services/core/turn-power/turn-levels.ts',
    'A decorator at the registration seam, on the terms `trace-runtime.ts` is ' +
      'one: it records the level the turn runs at and hands back the generator ' +
      'the caller asked for, starting nothing of its own.',
  ],
  [
    'apps/server/src/services/core/runtime-seam/attach-turn-rules.ts',
    'A decorator at the registration seam, on the terms `turn-levels.ts` is ' +
      'one: it builds and holds the turn’s rules object, then hands back the ' +
      'generator the caller asked for, starting nothing of its own.',
  ],
  [
    'apps/server/src/services/core/turn-power/turn-marks.ts',
    'A decorator at the registration seam, on the terms `turn-levels.ts` is ' +
      'one: it applies the marks a turn carries and hands back the generator ' +
      'the caller asked for, starting nothing of its own (DOR-3036).',
  ],
  [
    'apps/server/src/services/core/turn-power/teammate-turn-cost.ts',
    'A decorator at the registration seam, on the terms `trace-runtime.ts` is one: ' +
      'it reads what a teammate’s turn cost as the events pass and hands back the ' +
      'generator the caller asked for, starting nothing of its own (DOR-2956).',
  ],
  [
    'apps/server/src/services/telemetry/trace-runtime.ts',
    'A decorator around an already-resolved runtime. It starts nothing; it wraps ' +
      'the generator the dispatcher asked for so the span covers the real turn.',
  ],
  [
    'apps/server/src/services/telemetry/runtime-signin-watch.ts',
    'The sign-in watch, and a decorator on exactly the terms `trace-runtime.ts` ' +
      'is one: it wraps the generator a caller already asked for so a dead ' +
      'credential reaches the operator, and starts nothing of its own. It is ' +
      'registered at the same seam (`RuntimeRegistry.register`), sits OUTSIDE ' +
      'the tracing wrap, and re-yields every event untouched (DOR-1654).',
  ],
  [
    'apps/server/src/services/core/keep-awake/hold-during-turn.ts',
    'The keep-awake wrap, a decorator on the same terms as the two above: it is ' +
      'registered at the same seam (`RuntimeRegistry.register`), OUTSIDE the ' +
      'sign-in watch, wraps the generator a caller already asked for so the ' +
      'computer stays awake while it is consumed, and starts nothing of its own.',
  ],
  [
    'apps/server/src/services/core/runtime-seam/report-empty-turns.ts',
    'The empty-turn report (DOR-3606), a decorator on the same terms as the ' +
      'keep-awake one: registered at the same seam (`RuntimeRegistry.register`), it ' +
      'wraps the generator a caller already asked for, adds the no-response error to ' +
      'a turn that showed nothing, and starts nothing of its own.',
  ],
  [
    'apps/server/src/services/core/runtime-seam/wait-for-turn-tools.ts',
    'The wait for a turn’s tools, a decorator on the same terms as the empty-turn ' +
      'report: registered at the same seam (`RuntimeRegistry.register`), on the ' +
      'runtime itself, it forwards a turn a caller already asked for once the first ' +
      'mini-app scan is done (or ends it at a Stop during that wait), and starts ' +
      'nothing of its own.',
  ],
  [
    'apps/server/src/services/runtimes/shared/tools/record-tool-use.ts',
    'The audit wrap (spec `audit-trail` PR3), a decorator on the same terms as the ' +
      'keep-awake one: registered at the same seam (`RuntimeRegistry.register`), it ' +
      'wraps the generator a caller already asked for, only reads the tool events ' +
      'that pass through it, and starts nothing of its own.',
  ],
  [
    'apps/server/src/services/session/turn-port/pause/wait-for-turn-slot.ts',
    'The wait for an agent program, a decorator at the same seam on the same terms: ' +
      'it forwards a turn a caller already asked for once a program is free, and ' +
      'starts nothing of its own.',
  ],
  [
    'apps/server/src/services/session/turn-port/pause/hold-paused-turns.ts',
    'The pause hold (spec `audit-trail` PR5), a decorator on the same terms as the ' +
      'keep-awake one: registered at the same seam (`RuntimeRegistry.register`), it ' +
      'forwards a turn a caller already asked for, or refuses it for a paused agent, ' +
      'and starts nothing of its own.',
  ],
]);

/**
 * The runtime methods that START or STEER work; anything else is a read.
 *
 * `deliverIntoTurn` joins them (task 4.1): a steer and a stage are both WRITES
 * into a live turn, authorized identically to `sendMessage`, so they must reach
 * the runtime only through the dispatcher's two gates — `deliverSteer` for a
 * steer, `deliverStage` for a stage — never around them.
 */
const TURN_STARTERS = [
  {
    needle: '.sendMessage(',
    dispatcherFile: 'apps/server/src/services/session/message-dispatcher/turn-deps.ts',
  },
  {
    needle: '.executeCommandIntent(',
    // Metered there since DOR-5696, as `.sendMessage(` is.
    dispatcherFile: 'apps/server/src/services/session/message-dispatcher/turn-deps.ts',
  },
  {
    needle: '.deliverIntoTurn(',
    dispatcherFile: 'apps/server/src/services/session/message-dispatcher.ts',
  },
];

/**
 * Files under `SCOPE` whose working-tree contents contain `needle`.
 *
 * `--untracked` so an uncommitted new file is visible too; gitignored trees
 * (`dist/`, `node_modules/`) stay invisible without a skip list that could rot.
 * A `git` failure THROWS rather than reporting "nothing found": a guard that
 * cannot look must not pass.
 *
 * @param needle - The fixed string to search for.
 */
function filesCalling(needle: string): string[] {
  try {
    const stdout = execFileSync(
      'git',
      [
        'grep',
        '--untracked',
        '--files-with-matches',
        '-F',
        needle,
        '--',
        SCOPE,
        // Tests may drive a runtime directly; they are not production callers.
        ':(exclude)apps/server/src/**/__tests__/**',
        ':(exclude)apps/server/src/**/*.test.ts',
        // An adapter IMPLEMENTS these methods, and delegates between its own
        // internals. Confining the SDK to that tree is Hard Rule 2's job.
        ':(exclude)apps/server/src/services/runtimes/**',
      ],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    return stdout.split('\n').filter((line) => line !== '');
  } catch (err) {
    const status = (err as { status?: unknown }).status;
    // 1 is `git grep`'s "no lines matched", which is the passing case.
    if (status === 1) return [];
    throw err;
  }
}

describe('every person-initiated turn goes through the message dispatcher', () => {
  it.each(TURN_STARTERS)('nothing outside the dispatcher calls $needle', ({ needle }) => {
    const offenders = filesCalling(needle).filter((file) => !ALLOWED.has(file));

    expect(
      offenders,
      `These modules call ${needle} without going through the message dispatcher, so ` +
        `they keep the race it exists to remove: they can decide a session is free ` +
        `while another caller is deciding the same thing, they bypass the durable ` +
        `queue, and they can fire into an open permission ask. Route them through ` +
        `dispatchMessage / dispatchCommandIntent, or — if the call genuinely is not ` +
        `an ingress — add it to ALLOWED with the reason why.`
    ).toEqual([]);
  });

  it('the guard actually reaches the dispatcher, so a passing run means something', () => {
    // A grep that matched nothing anywhere would pass this suite while asserting
    // nothing at all. Each exact dispatcher call site must be found, every time.
    for (const { needle, dispatcherFile } of TURN_STARTERS) {
      expect(filesCalling(needle)).toContain(dispatcherFile);
    }
  });
});
