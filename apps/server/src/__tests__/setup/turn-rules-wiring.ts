/**
 * A server test file that reaches a turn starts with the rules object wired as the running server
 * wires it: this module, loaded for such a file by `turn-rules-setup.ts`, calls the same `wireTurnRules` that
 * `registerRuntimes` calls at boot (spec
 * `computer-side-starts-alone` §5.2). Without it the registration seam refuses every turn
 * (Security's conditions C2 and Q1), as production would with nothing wired.
 *
 * A test that checks the refusal itself takes the wiring away in its own `beforeEach`
 * (`setTurnRulesAttach(null)`), and `startup/__tests__/runtimes-agent-computer.test.ts` proves boot
 * wires it with no help from here.
 *
 * The seam still refuses a send with no run id, as production does. A test that sends straight
 * to a runtime, where production's dispatcher would have given the send its run, names one with
 * {@link testRunOpts}. Nothing in `src/` production code mints one.
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import type { RuntimeRegistry } from '../../services/core/runtime-registry.js';
import { homeOf, resolveAgentHome } from '../../services/core/agent-identity/agent-home.js';
import { attachTurnRules } from '../../services/core/runtime-seam/attach-turn-rules.js';
import { wireChainOrigins } from '../../services/core/turn-power/chain-origin/origin-seam.js';
import { setAccountProjects } from '@dorkos/shared/account-projects';
import { projectRegistry } from '../../services/projects/project-registry.js';
import { registerEarlyFileChecks } from '../../startup/runtimes/early-file-checks.js';
import { wireSpaceTurns } from '../../startup/runtimes/space-turn-wiring.js';
import { wireTurnRules } from '../../startup/runtimes/turn-rules-wiring.js';

const { hold } = wireTurnRules();
// The space side's half of a turn, this computer's file checks and the account rules' project
// list, filled as boot fills them.
wireSpaceTurns();
registerEarlyFileChecks();
setAccountProjects(projectRegistry);
// And who started each chat's chain, kept as boot keeps it; a test hands in its own database.
wireChainOrigins(undefined);

let made = 0;

/**
 * A test send's options with a made-up run id when it names none, as the dispatcher's run
 * record would give it. Test wiring only.
 *
 * @param opts - The send's options.
 */
export function testRunOpts<T extends MessageOpts>(opts?: T): T {
  if (opts?.runId !== undefined) return opts;
  made += 1;
  return { ...(opts ?? ({} as T)), runId: `test-run-${made}` };
}

/** A list the space computed that hides nothing: a test about tools names its own. */
const NOTHING_HIDDEN = { built: true, hidden: [], blockedAreas: [], blockedNote: '' };

/**
 * Hold a rules object for one test turn, as the registration seam does for a send, for a test
 * that drives a runtime directly rather than through the registry. Test wiring only.
 *
 * @param turn - The chat, the run, and the bound the turn runs under.
 * @returns The hold, to end when the test's turn ends.
 */
export function holdTestTurnRules(turn: {
  sessionId: string;
  runId: string;
  permissionCeiling?: TurnPermissionCeiling;
  unattended?: boolean;
  cwd?: string;
  tools?: Omit<TurnRulesTools, 'held'>;
}): ReturnType<typeof hold> {
  const { cwd, ...rest } = turn;
  const home = homeOf(resolveAgentHome(cwd));
  return hold({
    computerId: 'local',
    unattended: false,
    tools: NOTHING_HIDDEN,
    ...rest,
    ...(home !== undefined ? { home } : {}),
  });
}

/**
 * A runtime whose sends with no run id get a made-up one, OUTSIDE the registration seam, as the
 * dispatcher's run record gives one in production. The seam inside still refuses a send that
 * reaches it with none. Test wiring only.
 *
 * @param runtime - The runtime as the registry decorated it.
 */
export function withTestRunIds<R extends AgentRuntime>(runtime: R): R {
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) =>
          target.sendMessage(sessionId, content, testRunOpts(opts));
      }
      if (prop === 'executeCommandIntent' && typeof target.executeCommandIntent === 'function') {
        return (...args: Parameters<AgentRuntime['executeCommandIntent']>) =>
          target.executeCommandIntent(args[0], args[1], testRunOpts(args[2]));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Register a runtime as boot does, then give its registry sends with no run id a made-up one,
 * outside the registration seam ({@link withTestRunIds}), as the dispatcher's run record would.
 * Test wiring only.
 *
 * @param registry - The registry to register on.
 * @param runtime - The runtime to register.
 */
export function registerWithTestRunIds(registry: RuntimeRegistry, runtime: AgentRuntime): void {
  registry.register(runtime);
  // The registry keeps its decorated runtimes in a private map; only test wiring reaches it.
  const runtimes = (registry as unknown as { runtimes: Map<string, AgentRuntime> }).runtimes;
  const decorated = runtimes.get(runtime.type);
  if (decorated) runtimes.set(runtime.type, withTestRunIds(decorated));
}

/**
 * A runtime a test drives directly, sent to through the real registration seam that holds each
 * turn's rules object, with a made-up run id outside it. Test wiring only.
 *
 * @param runtime - The bare runtime.
 */
export function throughTestSeam<R extends AgentRuntime>(runtime: R): R {
  return withTestRunIds(attachTurnRules(runtime) as R);
}

/**
 * Hold a rules object for a live session a test reads the gate of directly, as the seam holds
 * one for each send: at the session's own turn bound, under a made-up run the session then names
 * (`turnRunId`). Test wiring only.
 *
 * @param session - The live session; its `turnRunId` is set to the made-up run.
 * @param sessionId - The id the turn was sent under.
 * @returns The id the object is held under, to pass as the sent id.
 */
export function heldTestTurn(
  session: { turnPermissionCeiling?: TurnPermissionCeiling; turnRunId?: string },
  sessionId = 'chat-test'
): string {
  const runId = testRunOpts().runId!;
  session.turnRunId = runId;
  holdTestTurnRules({
    sessionId,
    runId,
    ...(session.turnPermissionCeiling !== undefined
      ? { permissionCeiling: session.turnPermissionCeiling }
      : {}),
  });
  return sessionId;
}

/**
 * {@link heldTestTurn} for a session made in place: the session, holding an object. Test wiring only.
 *
 * @param sessionId - The id the turn was sent under.
 * @param session - The live session's fields; its `turnRunId` is set.
 */
export function heldTestSession<S extends object>(
  sessionId: string,
  session: S = {} as S
): S & { turnRunId: string } {
  heldTestTurn(session, sessionId);
  return session as S & { turnRunId: string };
}
