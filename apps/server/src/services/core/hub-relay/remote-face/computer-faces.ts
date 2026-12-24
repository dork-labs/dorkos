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
}
