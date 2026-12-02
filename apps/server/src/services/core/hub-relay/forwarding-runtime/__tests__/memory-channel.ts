/**
 * A channel to a computer held in memory, for the forwarding runtime's tests:
 * the computer's real read server behind it, every frame carried as the JSON
 * text the wire carries, and a drop that ends every open read at once.
 *
 * @module services/core/hub-relay/forwarding-runtime/tests/memory-channel
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import { READ_FEATURES, SERVED_READ_FEATURES, isReadOp } from '@dorkos/shared/wire/reads';
import type { AgentComputerReadServer } from '../../../session-relay/agent-computer-server.js';
import type { RelayStreamFrame } from '../../connection-types.js';
import { RELAY_COMPUTER_OFFLINE } from '../../relay-call-errors.js';
import type { RawStreamAsk, ReadChannel } from '../read-channel.js';
import type { ReadAsk } from '@dorkos/shared/wire/reads';

interface Open {
  onFrame: (frame: RelayStreamFrame) => void;
  onEnd: (error?: RelayError) => void;
}

/** The home's end of a computer's channel, in memory. */
export class MemoryChannel implements ReadChannel {
  /** Every request frame sent, as the wire carries it. */
  readonly sent: string[] = [];
  /** Whether the link is up. */
  up = true;
  private next = 0;
  private readonly streams = new Map<string, Open>();

  /**
   * @param server - The computer's read server.
   * @param features - What the two agreed; every read by default.
   */
  constructor(
    private readonly server: AgentComputerReadServer,
    private readonly features: readonly string[] = SERVED_READ_FEATURES
  ) {}

  agreed(): readonly string[] {
    return this.features;
  }

  open(
    ask: ReadAsk | RawStreamAsk,
    onFrame: (frame: RelayStreamFrame) => void,
    onEnd: (error?: RelayError) => void
  ): () => void {
    this.next += 1;
    const streamId = `s${this.next}`;
    const text = JSON.stringify({
      type: 'request',
      id: `r${this.next}`,
      request: { ...ask, streamId },
    });
    // Noted before any check of its own, so a caller that sends what was not agreed is seen.
    this.sent.push(text);
    const feature = isReadOp(ask.op) ? READ_FEATURES[ask.op] : 'session.snapshot';
    if (!this.up || !this.features.includes(feature)) {
      queueMicrotask(() => onEnd(RELAY_COMPUTER_OFFLINE));
      return () => undefined;
    }
    this.streams.set(streamId, { onFrame, onEnd });
    this.server.handle(JSON.parse(text) as never, (raw) => {
      const frame = JSON.parse(JSON.stringify(raw)) as {
        type: string;
        streamId?: string;
        frame?: RelayStreamFrame;
        error?: RelayError;
      };
      const one = frame.streamId === undefined ? undefined : this.streams.get(frame.streamId);
      if (!one) return;
      if (frame.type === 'stream.frame') one.onFrame(frame.frame!);
      if (frame.type === 'stream.end') {
        this.streams.delete(frame.streamId!);
        one.onEnd(frame.error);
      }
    });
    return () => {
      if (this.streams.delete(streamId)) this.server.stop(streamId);
    };
  }

  /** Cut the link: every open read ends now, and nothing more goes out. */
  drop(): void {
    this.up = false;
    this.server.closeAll();
    const open = [...this.streams.values()];
    this.streams.clear();
    for (const one of open) one.onEnd(RELAY_COMPUTER_OFFLINE);
  }
}
