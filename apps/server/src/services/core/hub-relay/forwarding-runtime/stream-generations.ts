/**
 * The stream cursor of a chat on another computer (spec
 * `space-computer-contract` §6.2, step W8): the home's own generation for each
 * seq space the computer serves.
 *
 * A durable stream names each frame by the chat, a generation and a seq, and
 * resumes a client only when the cursor's generation is the one serving now.
 * The seqs are the computer's own and pass through unchanged. The generation
 * is the home's: for each chat this map keeps the computer's boot, its process
 * epoch and its generation for the chat, and the home generation minted for
 * that triple. When any of the three changes, a new home generation is
 * minted, so a cursor from before a computer restart (or a replaced counter)
 * never resumes: the client gets one fresh snapshot.
 *
 * Before the home has seen anything for a chat it answers `g0`, the
 * generation no space owns, so a client's first resume also gets a snapshot.
 *
 * @module services/core/hub-relay/forwarding-runtime/stream-generations
 */
import { UNOWNED_STREAM_GENERATION, mintStreamGeneration } from '@dorkos/shared/session-stream';

/** One chat's seq space on the computer, and the home generation standing for it. */
export interface ComputerSpace {
  /** The computer's boot when the home learned it. */
  bootId: string;
  /** The computer process's stream epoch. */
  epoch: number;
  /** The computer's generation for the chat. */
  generation: string;
  /** The home's generation for this space. */
  home: string;
}

/** Every chat's seq space on one computer, as the home knows it. */
export class StreamGenerations {
  private readonly spaces = new Map<string, ComputerSpace>();

  /**
   * Learn a chat's space from a snapshot or a frame; a new one mints a new home generation.
   *
   * @param sessionId - The chat.
   * @param space - Its boot, epoch and generation on the computer.
   * @returns The space, with its home generation.
   */
  learn(sessionId: string, space: Omit<ComputerSpace, 'home'>): ComputerSpace {
    const held = this.spaces.get(sessionId);
    if (
      held &&
      held.bootId === space.bootId &&
      held.epoch === space.epoch &&
      held.generation === space.generation
    ) {
      return held;
    }
    const learned = { ...space, home: mintStreamGeneration() };
    this.spaces.set(sessionId, learned);
    return learned;
  }

  /**
   * The space a chat's stream resumes in, or `null` when the home holds none
   * for the computer's current boot. A space from another boot is let go.
   *
   * @param sessionId - The chat.
   * @param bootId - The computer's boot now, or `null` when unknown.
   */
  current(sessionId: string, bootId: string | null): ComputerSpace | null {
    const held = this.spaces.get(sessionId);
    if (!held) return null;
    if (bootId !== null && held.bootId === bootId) return held;
    this.spaces.delete(sessionId);
    return null;
  }

  /**
   * The home generation a chat's stream is served under now: `g0` before the
   * home has seen anything for it, or after its space was let go.
   *
   * @param sessionId - The chat.
   * @param bootId - The computer's boot now.
   */
  generation(sessionId: string, bootId: string | null): string {
    return this.current(sessionId, bootId)?.home ?? UNOWNED_STREAM_GENERATION;
  }

  /**
   * Let a chat's space go: the computer said its cursor is stale.
   *
   * @param sessionId - The chat.
   */
  forget(sessionId: string): void {
    this.spaces.delete(sessionId);
  }
}

/** A frame id the computer stamped: `<sessionId>-<epoch>-<generation>-<seq>`. */
const FRAME_ID = /-(\d+)-(g\d+)-(\d+)$/;

/**
 * The epoch, generation and seq of a frame id, or `null` when it is not one
 * the computer would stamp for this chat.
 *
 * @param sessionId - The chat.
 * @param id - The frame's id.
 */
export function readFrameId(
  sessionId: string,
  id: string | undefined
): { epoch: number; generation: string; seq: number } | null {
  if (id === undefined || !id.startsWith(`${sessionId}-`)) return null;
  const match = FRAME_ID.exec(id);
  if (!match || match.index !== sessionId.length) return null;
  return { epoch: Number(match[1]), generation: match[2]!, seq: Number(match[3]) };
}

/**
 * The cursor sent to the computer: its own epoch and generation, and the seq.
 *
 * @param sessionId - The chat.
 * @param space - Its space on the computer.
 * @param seq - The last seq the client saw.
 */
export function wireCursor(sessionId: string, space: ComputerSpace, seq: number): string {
  return `${sessionId}-${space.epoch}-${space.generation}-${seq}`;
}
