/**
 * Which process runs which chat, and ending those that are left (spec
 * `space-computer-contract` §5.2, proof O9): a stop may say a chat ended only
 * once the operating system says its process, and every process that one
 * started, is gone.
 *
 * A process is known by its pid AND its start time, so a reused pid is never
 * taken for it. Each is signalled by its own pid, checked right before, never
 * as a group.
 *
 * @module services/runtimes/claude-code/sessions/processes/chat-processes
 */
import type { OwnedProcess } from '@dorkos/shared/running-chats';
import type { AgentSession } from '../../agent-types.js';
import {
  descendantsOf,
  graceSleep,
  sharedWarmProcessLedger,
  systemProcessProbe,
  type ProcessProbe,
  type WarmProcessLedger,
} from '../warm-process-ledger.js';

/** How often the children are listed again while the chat is being ended. */
const LOOK_EVERY_MS = 500;

/** How long what is left gets to go after each signal. */
const GRACE_MS = 1_000;

/** How often that wait looks. */
const POLL_MS = 100;

/** The pids running each session, from spawn to exit. */
const pidsOf = new WeakMap<AgentSession, Set<number>>();

/**
 * Remember a process as this session's until it exits.
 *
 * @param session - The session it runs.
 * @param pid - Its pid; `undefined` when it never started.
 * @returns What to call when it exits.
 */
export function holdChatProcess(session: AgentSession, pid: number | undefined): () => void {
  if (pid === undefined) return () => undefined;
  const pids = pidsOf.get(session) ?? new Set<number>();
  pidsOf.set(session, pids.add(pid));
  return () => void pids.delete(pid);
}

/**
 * The pids running a session now, by number alone: enough to look for a job
 * under them, never enough to signal one ({@link chatProcessesOf}).
 *
 * @param session - The session.
 */
export function chatPidsOf(session: AgentSession): readonly number[] {
  return [...(pidsOf.get(session) ?? [])];
}

/**
 * The session's own processes, or `undefined` when one may run that cannot be
 * named: a turn on the resume path, whose process the SDK starts itself, one
 * still booting, or one whose start time was never read.
 *
 * @param session - The session.
 * @param live - Whether the runtime has anything running for it.
 * @param ledger - Where each start time was written down at spawn.
 */
export function chatProcessesOf(
  session: AgentSession | undefined,
  live: boolean,
  ledger: Pick<WarmProcessLedger, 'read'> = sharedWarmProcessLedger()
): readonly OwnedProcess[] | undefined {
  const pids = [...((session && pidsOf.get(session)) ?? [])];
  if (pids.length === 0) return live ? undefined : [];
  const recorded = ledger.read()?.processes ?? [];
  const named = recorded.filter((one) => pids.includes(one.pid));
  return named.length === pids.length ? named : undefined;
}

/** What {@link endChatProcesses} reads and waits with; tests hand in their own. */
export interface EndProcessesDeps {
  /** The operating system. */
  probe?: Pick<ProcessProbe, 'startTimeOf' | 'processTable' | 'signal'>;
  /** Wait. */
  sleep?: (ms: number) => Promise<void>;
}

/** Processes, everything they started, and whether each still runs. */
function processTree(
  roots: readonly OwnedProcess[],
  probe: NonNullable<EndProcessesDeps['probe']>
) {
  const listed = new Map<string, OwnedProcess>();
  let allListed = true;
  const add = (one: OwnedProcess) => void listed.set(`${one.pid} ${one.startedAt}`, one);
  const stateOf = ({ pid, startedAt }: OwnedProcess): 'gone' | 'running' | 'unknown' => {
    if (!probe.signal(pid, 0)) return 'gone';
    const now = probe.startTimeOf(pid);
    if (now !== null) return now === startedAt ? 'running' : 'gone';
    return probe.signal(pid, 0) ? 'unknown' : 'gone';
  };
  const look = (): void => {
    // Only from parents still proven to be ours: a reused pid's children are a stranger's.
    const parents = [...listed.values()].filter((one) => stateOf(one) === 'running');
    if (parents.length === 0) return;
    const table = probe.processTable();
    if (table === null) return void (allListed = false);
    for (const pid of descendantsOf(
      parents.map((one) => one.pid),
      table
    )) {
      const startedAt = probe.startTimeOf(pid);
      if (startedAt !== null) add({ pid, startedAt });
      else if (probe.signal(pid, 0)) allListed = false;
    }
  };

  roots.forEach(add);
  look();
  return { listed, look, stateOf, allListed: () => allListed };
}

/**
 * A chat's processes and everything they started, as the system lists them
 * now. Asked before the runtime ends the chat, since a child whose parent is
 * gone can no longer be found.
 *
 * @param roots - The chat's own processes, as the runtime names them.
 * @param deps - See {@link EndProcessesDeps}.
 * @returns Every one of them, or `undefined` when they could not all be listed.
 */
export function listChatProcesses(
  roots: readonly OwnedProcess[],
  { probe = systemProcessProbe }: Pick<EndProcessesDeps, 'probe'> = {}
): readonly OwnedProcess[] | undefined {
  const tree = processTree(roots, probe);
  return tree.allListed() ? [...tree.listed.values()] : undefined;
}

/**
 * End a chat's processes and everything they started: list the children while
 * their parent lives, let the runtime end the chat, then end what is left.
 *
 * @param roots - The chat's own processes, as the runtime names them.
 * @param endChat - Asks the runtime to end the chat.
 * @param deps - See {@link EndProcessesDeps}.
 * @returns True only when every one of them is known to be gone.
 */
export async function endChatProcesses(
  roots: readonly OwnedProcess[],
  endChat: () => Promise<unknown>,
  { probe = systemProcessProbe, sleep = graceSleep }: EndProcessesDeps = {}
): Promise<boolean> {
  const { listed, look, stateOf, allListed } = processTree(roots, probe);
  let ending = true;
  const ended = endChat().finally(() => (ending = false));
  while (ending) {
    await Promise.race([ended.catch(() => undefined), sleep(LOOK_EVERY_MS)]);
    if (ending) look();
  }
  await ended.catch(() => undefined);

  const left = () => [...listed.values()].filter((one) => stateOf(one) !== 'gone');
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    look();
    for (const one of left()) if (stateOf(one) === 'running') probe.signal(one.pid, signal);
    for (let waited = 0; left().length > 0 && waited < GRACE_MS; waited += POLL_MS)
      await sleep(POLL_MS);
  }
  return allListed() && left().length === 0;
}
