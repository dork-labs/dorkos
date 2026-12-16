/**
 * One read over the channel to a computer (spec `space-computer-contract`
 * §6.2, step W8): take a place, open the read, join its parts strictly in
 * order, and parse the whole answer by the read's allow list only after its
 * last part.
 *
 * The joiner ends the read with `read_broken` on a gap, a repeat, a part out
 * of order, a part after `last`, a frame that is not a part, or a part over
 * 512 KB; with `read_too_large` the moment the joined bytes pass 16 MB, the
 * parts so far thrown away; and with `read_bad_answer` when the whole is not
 * the read's shape. An answer is used whole or not at all.
 *
 * @module services/core/hub-relay/forwarding-runtime/read-channel
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  READ_ANSWER_MAX_BYTES,
  READ_PART_EVENT,
  ReadPartSchema,
  readBadAnswer,
  readBroken,
  readTooLarge,
  type AnsweredReadOp,
  type RawStreamAsk,
  type ReadAsk,
  type ReadAskOf,
} from '@dorkos/shared/wire/reads';
import { READ_ANSWERS, type ReadAnswer } from '@dorkos/shared/wire/read-answers';
import type { RelayStreamFrame } from '../connection-types.js';
import { readFailed } from './remote-errors.js';
import type { ReadSlots } from './read-slots.js';

/**
 * The raw stream ask, for the in-memory channel the forwarding tests read through.
 *
 * @internal Exported for testing.
 */
export type { RawStreamAsk };

/** The channel to one computer, as a forwarding runtime reads through it. */
export interface ReadChannel {
  /** The agent-computer features both sides agreed on this connection. */
  agreed(): readonly string[];
  /**
   * Open a read or a raw stream. Frames come in order; `onEnd` is called
   * exactly once, with the refusal when there is one.
   *
   * @returns Close it from this side.
   */
  open(
    ask: ReadAsk | RawStreamAsk,
    onFrame: (frame: RelayStreamFrame) => void,
    onEnd: (error?: RelayError) => void
  ): () => void;
}

/** How long a read may go without a part before it is given up. */
const READ_IDLE_MS = 30_000;

/**
 * How long one read may take in all, however steadily its parts come.
 *
 * @internal Exported for testing.
 */
export const READ_DEADLINE_MS = 5 * 60_000;

/**
 * The joined parts of one answer, held only until the last arrives.
 *
 * @internal Exported for testing.
 */
export class ReadJoiner {
  private next = 0;
  private bytes = 0;
  private done = false;
  private readonly chunks: Buffer[] = [];

  /**
   * Start joining one read's answer.
   *
   * @param op - The read, named in every refusal.
   */
  constructor(private readonly op: AnsweredReadOp) {}

  /**
   * Take one frame.
   *
   * @returns `more` to wait for the next, `last` when the answer is whole, or why it ends.
   */
  add(frame: RelayStreamFrame): 'more' | 'last' | RelayError {
    const part = frame.event === READ_PART_EVENT ? ReadPartSchema.safeParse(frame.data) : null;
    if (!part?.success || this.done || part.data.index !== this.next) return this.fail();
    this.next += 1;
    const chunk = Buffer.from(part.data.data, 'base64url');
    this.bytes += chunk.length;
    if (this.bytes > READ_ANSWER_MAX_BYTES) {
      this.chunks.length = 0;
      this.done = true;
      return readTooLarge(this.op);
    }
    this.chunks.push(chunk);
    if (!part.data.last) return 'more';
    this.done = true;
    return 'last';
  }

  /** The whole answer, parsed by the read's allow list, or why it cannot be used. */
  answer(): { ok: true; answer: unknown } | { ok: false; error: RelayError } {
    if (!this.done || this.chunks.length === 0) return { ok: false, error: readBroken(this.op) };
    try {
      const raw: unknown = JSON.parse(Buffer.concat(this.chunks).toString('utf8'));
      const parsed = READ_ANSWERS[this.op].safeParse(raw);
      return parsed.success
        ? { ok: true, answer: parsed.data }
        : { ok: false, error: readBadAnswer(this.op) };
    } catch {
      return { ok: false, error: readBadAnswer(this.op) };
    }
  }

  private fail(): RelayError {
    this.done = true;
    this.chunks.length = 0;
    return readBroken(this.op);
  }
}

/**
 * Read one answer: take a place, open, join, parse.
 *
 * @param channel - The channel to the computer.
 * @param slots - That computer's read places.
 * @param ask - The read.
 * @returns The answer, as the read's allow list takes it.
 * @throws {RemoteRuntimeError} with `REMOTE_READ_FAILED` and the wire's refusal.
 */
export async function readAnswer<Op extends AnsweredReadOp>(
  channel: ReadChannel,
  slots: ReadSlots,
  ask: ReadAskOf<Op> & { op: Op }
): Promise<ReadAnswer<Op>> {
  const release = await slots.take();
  try {
    return await new Promise<ReadAnswer<Op>>((resolve, reject) => {
      const joiner = new ReadJoiner(ask.op);
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let close: () => void = () => undefined;
      // However steadily its parts come, a read ends by its deadline.
      const deadline = setTimeout(() => finish(readBroken(ask.op)), READ_DEADLINE_MS);
      (deadline as { unref?: () => void }).unref?.();
      const finish = (error: RelayError | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        clearTimeout(deadline);
        close();
        if (error) return reject(readFailed(error));
        const whole = joiner.answer();
        if (whole.ok) resolve(whole.answer as ReadAnswer<Op>);
        else reject(readFailed(whole.error));
      };
      const idle = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => finish(readBroken(ask.op)), READ_IDLE_MS);
        (timer as { unref?: () => void }).unref?.();
      };
      close = channel.open(
        ask as ReadAsk,
        (frame) => {
          const step = joiner.add(frame);
          if (step === 'more') return idle();
          finish(step === 'last' ? null : step);
        },
        (error) => finish(error ?? readBroken(ask.op))
      );
      if (!settled) idle();
    });
  } finally {
    release();
  }
}
