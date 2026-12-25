/**
 * A remote run's stop and answer, routed to its computer (spec
 * `space-computer-contract` §5.2, §6.1, §6.4 "Stop"; step W16). The space
 * face's stop and answer paths (the Stop button, a task stop, a pause, a
 * person's answer) ask here first: a run another computer owns goes to that
 * computer's remote face, and only a run of this Mac reaches this Mac's face.
 * The port's stop and a pause are on the computer entry's import list, so they
 * reach {@link stopRemoteRun} as `RemoteQueueSources.stopRun`, which a home's
 * startup supplies (`startup/computers/remote-hand-over.ts`).
 *
 * - **Routed by the run's owner** (`host:<hostId>:<bootId>`), the home's own
 *   record, never by anything a computer says. A run whose computer the home
 *   can no longer reach by its record is never stopped at this Mac: its stop
 *   is `unconfirmed`, its answer refused.
 * - **Only while the run is that computer's** (Security's rule for W16): the
 *   owner and the current send (`RemoteLeases.currentSend`) are read before
 *   the stop or answer goes and again once it is answered. A receipt that
 *   comes after the run changed owner or was sent again reads `unconfirmed`,
 *   so it never writes `stopped`; an answer then reads false.
 * - **Who asked is the home's.** Each stop and answer is recorded by the
 *   controls startup installs, with the actor of the request's own scope;
 *   nothing the computer sends names who.
 *
 * @module services/runs/remote-runs/remote-run-face
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import type { RunStore } from '../run-store.js';
import {
  bootOfRemoteOwner,
  hostOfRemoteOwner,
  isRemoteRunOwner,
} from '../wire-receipts/remote-owner.js';
import type { RemoteLeases } from './remote-lease.js';

/** What a remote run's stop and answer reach: its computer's face, as startup wraps it. */
export interface RemoteRunControls {
  /** Stop one run, or one registered item of it. */
  stop(runId: string, backgroundWorkId?: string): Promise<InterruptReceipt>;
  /** A person's answer to one ask of the run; whether the computer applied it. */
  answer(runId: string, interactionId: string, response: TurnAnswer): Promise<boolean>;
  /** Whether the run is live there, from the computer's latest status, for the boot that owns it. */
  isLive(runId: string, ownerBootId: string): 'live' | 'not_live' | 'unknown';
}

/** What routing reads: each computer's controls by its record, and the home's leases. */
export interface RemoteRunRouting {
  /** The controls of the computer a `dork:host:` reference names, or `null` when unreachable. */
  controlsOf(hostRef: string): RemoteRunControls | null;
  readonly leases: Pick<RemoteLeases, 'currentSend'>;
}

/** The receipt for a stop no computer confirmed. */
const UNCONFIRMED: InterruptReceipt = { outcome: 'unconfirmed', runtime: 'unknown' };

let installed: RemoteRunRouting | null = null;

/**
 * Install this home's routing of remote runs' stops and answers. Startup calls
 * it once on a home; `null` withdraws it. An agent computer installs none.
 *
 * @param routing - Each computer's controls, and the leases.
 */
export function installRemoteRunRouting(routing: RemoteRunRouting | null): void {
  installed = routing;
}

/** A run as it stood when its stop or answer went. */
interface Sent {
  readonly controls: RemoteRunControls | null;
  readonly owner: string;
  readonly send: number | undefined;
}

/** The run's computer, if another computer owns it; `undefined` for a run of this Mac. */
function sentTo(runs: Pick<RunStore, 'get'>, runId: string): Sent | undefined {
  const owner = runs.get(runId)?.ownerEpoch ?? null;
  if (!isRemoteRunOwner(owner)) return undefined;
  const host = hostOfRemoteOwner(owner);
  const controls = host === null || installed === null ? null : installed.controlsOf(host);
  return { controls, owner: owner!, send: installed?.leases.currentSend(runId) };
}

/** Whether the run is still exactly as it stood when its stop or answer went. */
function stillSent(runs: Pick<RunStore, 'get'>, runId: string, sent: Sent): boolean {
  return (
    runs.get(runId)?.ownerEpoch === sent.owner && installed?.leases.currentSend(runId) === sent.send
  );
}

/**
 * Stop a run another computer owns, through that computer's face.
 *
 * @param runs - The run record.
 * @param runId - The run.
 * @param backgroundWorkId - One item the run registered, for a task stop.
 * @returns The receipt, or `undefined` for a run of this Mac (its own face stops it).
 */
export async function stopRemoteRun(
  runs: Pick<RunStore, 'get'>,
  runId: string,
  backgroundWorkId?: string
): Promise<InterruptReceipt | undefined> {
  const sent = sentTo(runs, runId);
  if (sent === undefined) return undefined;
  if (sent.controls === null) return UNCONFIRMED;
  const receipt = await sent.controls.stop(runId, backgroundWorkId);
  return stillSent(runs, runId, sent) ? receipt : UNCONFIRMED;
}

/**
 * Answer one ask of a run another computer owns, through that computer's face.
 *
 * @param runs - The run record.
 * @param runId - The run.
 * @param interactionId - The ask's id.
 * @param response - The person's answer; their proof was checked by the caller.
 * @returns Whether it was applied, or `undefined` for a run of this Mac.
 */
export async function answerRemoteRun(
  runs: Pick<RunStore, 'get'>,
  runId: string,
  interactionId: string,
  response: TurnAnswer
): Promise<boolean | undefined> {
  const sent = sentTo(runs, runId);
  if (sent === undefined) return undefined;
  if (sent.controls === null) return false;
  const applied = await sent.controls.answer(runId, interactionId, response);
  return applied && stillSent(runs, runId, sent);
}

/**
 * Whether a run another computer owns is live there (spec §5.2, W17): `live`
 * when its computer's latest status holds it, `not_live` when a status of its
 * own boot did not and nothing is owed for it, and `unknown` while the
 * computer is away, has restarted, still owes facts for it, or cannot be
 * reached. Unknown is treated as live.
 *
 * @param runs - The run record.
 * @param runId - The run.
 * @returns The answer, or `undefined` for a run of this Mac.
 */
export function remoteRunLiveness(
  runs: Pick<RunStore, 'get'>,
  runId: string
): 'live' | 'not_live' | 'unknown' | undefined {
  const sent = sentTo(runs, runId);
  if (sent === undefined) return undefined;
  const boot = bootOfRemoteOwner(sent.owner);
  if (sent.controls === null || boot === null) return 'unknown';
  return sent.controls.isLive(runId, boot);
}

/**
 * Whether a run is owned by another computer, so this Mac's face never holds it.
 *
 * @param runs - The run record.
 * @param runId - The run.
 */
export function isRemoteRun(runs: Pick<RunStore, 'get'>, runId: string): boolean {
  return isRemoteRunOwner(runs.get(runId)?.ownerEpoch ?? null);
}
