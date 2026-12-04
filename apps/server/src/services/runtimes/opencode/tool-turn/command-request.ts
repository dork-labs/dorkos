/** Own the input binding and the response of a long-running native command POST. */
import type { StreamEvent } from '@dorkos/shared/types';
import { logger, logError } from '../../../../lib/logger.js';
import type { OpenCodeWireEvent } from '../events/event-mapper.js';
import type { OpenCodeTurnBody } from '../messaging/turn-input.js';
import type { RegisteredCommand } from '../messaging/installed-command-dispatch.js';

type CommandMessage = Awaited<ReturnType<RegisteredCommand['bind']>>;

/** Keep the SSE owner active through approvals and idle, even if the HTTP reply is lost. */
export class OpenCodeCommandRequest {
  private binding?: CommandMessage;
  private committed?: () => void;
  private finished = false;
  private discardPreparation?: () => void;
  private admitted = false;

  constructor(
    private readonly registered: RegisteredCommand,
    private readonly emit: (event: StreamEvent) => void
  ) {}

  async bind(sessionId: string, body: OpenCodeTurnBody): Promise<string> {
    this.binding = await this.registered.bind(sessionId, body);
    return this.binding.messageID;
  }

  discardIfUnsent(discard: () => void): void {
    this.discardPreparation = discard;
  }

  send(sessionID: string, commit?: () => void): void {
    const binding = this.binding;
    if (!binding) throw new Error('OpenCode command input has not been prepared.');
    this.committed = commit;
    const uncertain = () => {
      if (!this.finished && !this.admitted)
        this.emit({
          type: 'system_status',
          data: { message: 'Waiting for OpenCode to confirm the command.' },
        });
    };
    // Once the call starts, a native message may already exist even if its reply never lands.
    this.discardPreparation = undefined;
    void binding.send().then((result) => {
      if (this.finished) return;
      // Once submitted, even a native 400/404 cannot identify a refusal of this
      // message. Keep consuming the turn's events until its existing owner settles it.
      const info = result.data?.info;
      if (
        info?.role === 'assistant' &&
        info.sessionID === sessionID &&
        info.parentID === binding.messageID
      )
        this.accept();
      else uncertain();
    }, uncertain);
  }

  observe(event: OpenCodeWireEvent): void {
    if (event.type !== 'message.updated' || !this.binding) return;
    const info = event.properties.info;
    if (info.role === 'user' && info.id === this.binding.messageID) this.accept();
  }

  private accept(): void {
    this.admitted = true;
    this.committed?.();
    this.committed = undefined;
  }

  async close(): Promise<void> {
    this.finished = true;
    this.committed = undefined;
    const discard = this.discardPreparation;
    this.discardPreparation = undefined;
    try {
      discard?.();
    } finally {
      await this.binding?.release();
    }
  }
}

/**
 * Release a turn's command input, if it had one; a failure is logged, never thrown,
 * so the turn's teardown carries on.
 *
 * @param request - The turn's command request, or `undefined` for an ordinary prompt.
 */
export async function releaseCommandRequest(
  request: OpenCodeCommandRequest | undefined
): Promise<void> {
  await request
    ?.close()
    .catch((error) =>
      logger.warn('[OpenCodeRuntime] could not release command input', logError(error))
    );
}
