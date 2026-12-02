/**
 * The home's open reads and streams on one in-process connection (step W8):
 * what the real connection keeps for them, with the frames carried as the
 * wire carries them, as JSON text the other end decodes by its own schema.
 *
 * @module test-utils/wire-runner-streams
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import { READ_FEATURES, isReadOp } from '@dorkos/shared/wire/reads';
import type { WireReadChannel, WireStreamFrame } from './wire-conformance.js';

/** The connection ended before or while a read was open. */
export const IN_PROCESS_OFFLINE: RelayError = {
  status: 503,
  code: 'internal',
  message: 'That computer is not connected right now.',
};

interface OpenStream {
  requestId: string;
  onFrame: (frame: WireStreamFrame) => void;
  onEnd: (error?: RelayError) => void;
}

/** One in-process connection's open reads and streams, on the home's side. */
export class InProcessStreams {
  private next = 0;
  private readonly open = new Map<string, OpenStream>();

  /**
   * Hold one connection's reads, sent over `send`.
   *
   * @param send - Send one frame's text to the computer; `false` when the connection is down.
   * @param agreed - What the two agreed.
   * @param named - What the computer named in its `hello`.
   */
  constructor(
    private readonly send: (text: string) => boolean,
    private readonly agreed: () => readonly string[],
    private readonly named: () => readonly string[]
  ) {}

  /** The channel a forwarding runtime reads through. */
  channel(): WireReadChannel {
    return {
      agreed: () => this.agreed(),
      open: (ask: never, onFrame, onEnd) => this.openOne(ask, onFrame, onEnd),
    };
  }

  /**
   * Take one frame the home's link let through.
   *
   * @param frame - The frame.
   */
  deliver(frame: unknown): void {
    const read = frame as {
      type?: string;
      id?: string;
      streamId?: string;
      frame?: WireStreamFrame;
      error?: RelayError;
    };
    if (read.type === 'stream.frame' && read.streamId) {
      this.open.get(read.streamId)?.onFrame(read.frame!);
    } else if (read.type === 'stream.end' && read.streamId) {
      this.end(read.streamId, read.error);
    } else if (read.type === 'error' && read.id) {
      const entry = [...this.open.entries()].find(([, one]) => one.requestId === read.id);
      if (entry) this.end(entry[0], read.error);
    }
  }

  /** The connection ended: every open read ends with it. */
  closeAll(): void {
    for (const id of [...this.open.keys()]) this.end(id, IN_PROCESS_OFFLINE);
  }

  private openOne(
    ask: { op: string },
    onFrame: (frame: WireStreamFrame) => void,
    onEnd: (error?: RelayError) => void
  ): () => void {
    const needs = ask.op === 'session.stream' ? this.named() : this.agreed();
    const feature = isReadOp(ask.op) ? READ_FEATURES[ask.op] : ask.op;
    const refused = !needs.includes(feature)
      ? ({ status: 501, code: 'needs_update', feature, message: 'Needs an update.' } as RelayError)
      : null;
    this.next += 1;
    const streamId = `s${this.next}`;
    const requestId = `r${this.next}`;
    const text = JSON.stringify({ type: 'request', id: requestId, request: { ...ask, streamId } });
    if (refused || !this.send(text)) {
      queueMicrotask(() => onEnd(refused ?? IN_PROCESS_OFFLINE));
      return () => undefined;
    }
    this.open.set(streamId, { requestId, onFrame, onEnd });
    return () => {
      if (this.open.delete(streamId)) this.send(JSON.stringify({ type: 'stream.close', streamId }));
    };
  }

  private end(streamId: string, error?: RelayError): void {
    const one = this.open.get(streamId);
    if (!one) return;
    this.open.delete(streamId);
    one.onEnd(error);
  }
}
