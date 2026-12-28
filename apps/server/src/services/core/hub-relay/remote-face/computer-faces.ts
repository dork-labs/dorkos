/**
 * The registry of computer faces (spec `space-computer-contract` §6.1; step
 * W15): which face a run goes to, by the computer its chat is bound to or its
 * agent is placed on. No computer named, or this Mac's own, is this Mac's
 * face, exactly as today (N7); any other computer gets one remote face, made
 * on first use and kept, so what it holds as sent outlives a redial.
 *
 * Generic over this Mac's face, so this folder never imports the launch path
 * (`getComputerTurnPort()` stays its one door on a Mac).
 *
 * @module services/core/hub-relay/remote-face/computer-faces
 */
import { RemoteComputerFace, type RemoteFaceDeps } from './remote-face.js';

/** The face a run goes to. */
export type ComputerFace<Mac> =
  | { readonly kind: 'mac'; readonly face: Mac }
  | { readonly kind: 'remote'; readonly computerId: string; readonly face: RemoteComputerFace };

/** Every computer's face, keyed by the computer's channel id. */
export class ComputerFaces<Mac> {
  private readonly remote = new Map<string, RemoteComputerFace>();

  /**
   * Build the registry over this Mac's face and the remote faces' sources.
   *
   * @param mac - This Mac's own face, or `undefined` before startup wired it.
   * @param ownComputerId - This Mac's own computer id, when it has one.
   * @param depsFor - What a remote face for one computer reads and sends through.
   */
  constructor(
    private readonly mac: () => Mac | undefined,
    private readonly ownComputerId: () => string | null,
    private readonly depsFor: (computerId: string) => RemoteFaceDeps
  ) {}

  /**
   * The face for a computer, or this Mac's when none is named.
   *
   * @param computerId - The computer the run's chat is bound to or its agent is placed on.
   * @returns `null` only when this Mac's face is asked for before startup wired it.
   */
  for(computerId: string | null): ComputerFace<Mac> | null {
    if (computerId === null || computerId === this.ownComputerId()) {
      const face = this.mac();
      return face === undefined ? null : { kind: 'mac', face };
    }
    let face = this.remote.get(computerId);
    if (!face) {
      face = new RemoteComputerFace(this.depsFor(computerId));
      this.remote.set(computerId, face);
    }
    return { kind: 'remote', computerId, face };
  }

  /**
   * Let go of a run's sent start on a computer's face, its prompt blocks with
   * it: the run is back in line or decided, so its next start renders fresh.
   * A computer with no face yet sent nothing to let go of.
   *
   * @param computerId - The computer's channel id.
   * @param runId - The run.
   */
  release(computerId: string, runId: string): void {
    this.remote.get(computerId)?.release(runId);
  }

  /**
   * A status from the computer was applied: its face sends what its stops,
   * rules pushes and kept answers still owe it (W16).
   *
   * @param computerId - The computer's channel id.
   */
  statusApplied(computerId: string): Promise<void> {
    // Made on first use: after a restart of the home, answers it kept are owed before any start.
    const face = this.for(computerId);
    return face?.kind === 'remote' ? face.face.statusApplied() : Promise.resolve();
  }

  /**
   * Let go of a run's sent start on whichever computer's face sent it: a pass
   * that ends a run knows its owner, not its channel. Run ids are unique, so
   * at most one face holds it.
   *
   * @param runId - The run.
   */
  releaseRun(runId: string): void {
    for (const face of this.remote.values()) face.release(runId);
  }
}

/** What the home's status and lost-contact passes reach of its faces. */
type InstalledFaces = Pick<ComputerFaces<unknown>, 'for' | 'release' | 'releaseRun'>;

let installed: InstalledFaces | null = null;

/**
 * Install this home's faces, so the status handler and the lost-contact pass
 * can let go of a run they put back in line or end. Startup calls it once; `null` withdraws it.
 *
 * @param faces - The faces startup composed.
 */
export function installComputerFaces(faces: InstalledFaces | null): void {
  installed = faces;
}

/** This home's faces, or `null` where none were composed (an agent computer, a test). */
export function computerFaces(): InstalledFaces | null {
  return installed;
}
