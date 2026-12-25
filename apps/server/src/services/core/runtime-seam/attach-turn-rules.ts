/**
 * Attach each turn's rules object at the registration seam (gate note §6 step
 * 1): every turn a runtime is asked to run, a message or a command intent,
 * builds one from the bound it is sent with and hands it to the computer
 * side's holder before the runtime starts. It changes no argument.
 *
 * It fails closed (Security's conditions C2 and Q1): when nothing is wired,
 * the send names no run record, or the build throws, the turn is refused with
 * `TurnRulesRefusedError` (code `turn_rules_refused`) before the runtime is asked to run anything.
 * No turn runs without its rules object, so no reader needs an old fallback.
 *
 * The object is held on the stream's first read, not when the send is called,
 * so a stream nobody reads holds and renews nothing. The stream's events pass
 * through the hold, which counts the background work the run starts and ends;
 * when the stream ends the holder keeps the object while that work runs
 * (condition C4).
 *
 * Wired inside the turn-level record in `decorate-runtime.ts`, so the bound it
 * reads is the one the runtime runs under, marks included, and the chat's
 * "set to Full" answer is already this turn's.
 *
 * The builder is space-side code (`core/turn-power/turn-rules/builder.ts`) and
 * the holder lives in the turn port (`session/turn-port/turn-rules/holder.ts`),
 * so startup hands in one function that builds and holds through
 * {@link setTurnRulesAttach} rather than this seam importing either.
 *
 * @module services/core/runtime-seam/attach-turn-rules
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { LaunchFolders } from '@dorkos/shared/session-folders';
import type { StreamEvent } from '@dorkos/shared/types';
import { turnAgentOf } from '@dorkos/shared/agent-facts';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';

/** What the seam hands the builder about one send. */
interface TurnRulesRequest {
  /** This computer's own id. */
  computerId: string;
  /** The run record the send belongs to (`MessageOpts.runId`). */
  runId: string;
  /** The chat the turn runs in. */
  sessionId: string;
  /** The bound the turn is sent with. */
  permissionCeiling?: TurnPermissionCeiling;
  /** The bound is a continuation's hold, which marks nothing (`MessageOpts.continuationHold`). */
  continuationHold?: true;
  /** Where the turn launches, for the home its agent-wide marks are read under. */
  cwd: string;
  /** Where its DorkOS tools' identity is read from, when that is not `cwd`. */
  toolsCwd?: string;
  /** Set when the turn can read what an earlier one left running (`LaunchFolders.carriesReads`). */
  carriesReads?: { sentCwd?: string };
  /** The agent the turn is dispatched as, when a server path names one. */
  forAgent?: string;
  /** Whether nobody can answer a card in this turn. */
  unattended: boolean;
}

/** One held run's handle, as the holder returns it. */
interface TurnRulesHandle {
  /** Pass one of the run's events. */
  observe(event: StreamEvent): void;
  /** The run's stream ended, however it ended; the probe says whether work still runs. */
  ended(stillWorking?: () => boolean): void;
}

/** Build one send's rules object and hold it for its (chat, run). */
export type TurnRulesAttach = (
  request: TurnRulesRequest
) => TurnRulesHandle | Promise<TurnRulesHandle>;

/** Thrown in place of a turn that has no rules object. */
class TurnRulesRefusedError extends Error {
  /** The machine-readable code every surface keys on. */
  readonly code = 'turn_rules_refused';

  /**
   * Refuse a turn that could not get its rules object.
   *
   * @param why - What was missing, for the log; never shown as a reason to retry.
   */
  constructor(readonly why: 'not wired' | 'no run record' | 'build failed') {
    super('This turn could not start: DorkOS could not check what it may do.');
    this.name = 'TurnRulesRefusedError';
  }
}

/** This computer's id on a Mac; the computer entry hands in its own. */
const COMPUTER_ID = 'local';

let attach: TurnRulesAttach | null = null;

/**
 * Hand in how a send's rules object is built and held. Called once at boot,
 * before any runtime registers; `null` takes it away, after which every turn
 * is refused.
 *
 * @param next - Builds the object on the space side and holds it.
 */
export function setTurnRulesAttach(next: TurnRulesAttach | null): void {
  attach = next;
}

/**
 * Where a turn launches, as its own runtime says: each has its own default folder. A stand-in that
 * does not say launches in the chat's folder, else the server's default.
 */
async function launchFoldersOf(
  runtime: AgentRuntime,
  sessionId: string,
  opts: MessageOpts | undefined
): Promise<LaunchFolders> {
  if (runtime.launchFolders) return runtime.launchFolders(sessionId, opts);
  return { cwd: opts?.cwd ?? runtime.getSessionCwd?.(sessionId) ?? DEFAULT_CWD };
}

/** Hold one turn's object, or refuse the turn. */
async function holdOrRefuse(
  runtime: AgentRuntime,
  sessionId: string,
  opts: MessageOpts | undefined
): Promise<TurnRulesHandle> {
  if (!attach) throw new TurnRulesRefusedError('not wired');
  const runId = opts?.runId;
  if (runId === undefined || runId.length === 0) throw new TurnRulesRefusedError('no run record');
  try {
    const folders = await launchFoldersOf(runtime, sessionId, opts);
    const forAgent = turnAgentOf(opts);
    return await attach({
      computerId: COMPUTER_ID,
      runId,
      sessionId,
      ...(opts?.permissionCeiling !== undefined
        ? { permissionCeiling: opts.permissionCeiling }
        : {}),
      ...(opts?.continuationHold === true ? { continuationHold: true as const } : {}),
      ...folders,
      ...(forAgent !== undefined ? { forAgent } : {}),
      unattended: opts?.unattended === true,
    });
  } catch {
    throw new TurnRulesRefusedError('build failed');
  }
}

/**
 * Run one turn under its rules object: held on the first read, before the
 * runtime is asked to start; every event passes through the hold; the hold
 * learns when the stream ends.
 */
async function* underRules(
  runtime: AgentRuntime,
  sessionId: string,
  opts: MessageOpts | undefined,
  start: () => AsyncGenerator<StreamEvent>
): AsyncGenerator<StreamEvent> {
  const hold = await holdOrRefuse(runtime, sessionId, opts);
  try {
    for await (const event of start()) {
      hold.observe(event);
      yield event;
    }
  } finally {
    // The warm process may still run helpers or shells after the stream; they keep the object.
    hold.ended(() => stillWorking(runtime, sessionId));
  }
}

/** Whether a runtime says it still runs background work for a chat. */
function stillWorking(runtime: AgentRuntime, sessionId: string): boolean {
  return (
    runtime.isHelperWorking?.(sessionId) === true ||
    (runtime.liveHelperIds?.(sessionId)?.length ?? 0) > 0
  );
}

/**
 * Wrap a runtime so every turn it starts holds a fresh rules object for its
 * (chat, run) first, or is refused.
 *
 * @param runtime - The runtime being registered.
 */
export function attachTurnRules(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (sessionId: string, content: string, opts?: MessageOpts) =>
          underRules(target, sessionId, opts, () => target.sendMessage(sessionId, content, opts));
      }
      if (prop === 'executeCommandIntent' && typeof target.executeCommandIntent === 'function') {
        return (...args: Parameters<AgentRuntime['executeCommandIntent']>) =>
          underRules(target, args[0], args[2], () => target.executeCommandIntent(...args));
      }
      // Receiver is the real target, so methods touching private fields resolve.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
