/**
 * Webhook adapter — sends Relay messages out as signed HTTP posts.
 *
 * A webhook only sends: each message routed to its address is POSTed to the
 * configured URL with signed headers (X-Signature, X-Timestamp, X-Nonce). It
 * takes no incoming posts; outside events come in through a connection's
 * events instead (spec `one-wake-and-watchers` §10.6).
 *
 * The signature is HMAC-SHA256 over `{timestamp}.{body}` with the outbound
 * secret, so the receiver can check it came from this DorkOS.
 *
 * @module relay/adapters/webhook
 */
import crypto from 'node:crypto';
import type { RelayEnvelope, AdapterManifest } from '@dorkos/shared/relay-schemas';
import { isWebhookSubject, WEBHOOK_SERVER_SUBJECT_REFUSAL } from '@dorkos/shared/relay-schemas';
import type {
  AdapterContext,
  DeliveryResult,
  WebhookAdapterConfig,
  RelayPublisher,
} from '../../types.js';
import { BaseRelayAdapter } from '../../base-adapter.js';

/** Header carrying how many relay hops the message being sent out has taken. */
const HOP_COUNT_HEADER = 'X-Relay-Hop-Count';

/** Header carrying the hop ceiling that applies to it. */
const MAX_HOPS_HEADER = 'X-Relay-Max-Hops';

/** Header carrying how many turns the message being sent out may still buy. */
const CALL_BUDGET_HEADER = 'X-Relay-Call-Budget';

/** Header carrying the instant, epoch ms, after which the chain is dead. */
const EXPIRES_AT_HEADER = 'X-Relay-Expires-At';

// === Manifest ===

/** Static adapter manifest for the Webhook built-in adapter. */
export const WEBHOOK_MANIFEST: AdapterManifest = {
  type: 'webhook',
  displayName: 'Webhook',
  description: 'Send messages over signed web requests.',
  iconId: 'webhook',
  category: 'automation',
  builtin: true,
  multiInstance: true,
  configFields: [
    {
      key: 'subject',
      label: 'Address',
      type: 'text',
      required: true,
      placeholder: 'relay.webhook.my-service',
      description: 'Your own address under relay.webhook., such as relay.webhook.my-service.',
    },
    {
      key: 'outbound.url',
      label: 'Outbound URL',
      type: 'url',
      required: true,
      placeholder: 'https://api.example.com/webhook',
      description: 'URL to POST outbound messages to.',
      section: 'Outbound',
      helpMarkdown: `The URL where DorkOS sends outbound messages. Requirements:
- Must accept **POST** requests with JSON body
- Should return **2xx** status for success
- Response body is ignored`,
    },
    {
      key: 'outbound.secret',
      label: 'Outbound Secret',
      type: 'password',
      required: true,
      description: 'HMAC-SHA256 secret for signing outbound requests (min 16 characters).',
      section: 'Outbound',
    },
    {
      key: 'outbound.headers',
      label: 'Custom Headers',
      // Declared `password`, not `textarea`. This field is where an
      // `Authorization: Bearer …` goes, and every secret-handling rule in the
      // server keys off this one word: masking in the API response, preserving
      // the stored value when the form sends back the mask, and moving the
      // value into the encrypted credential store instead of leaving it in
      // `adapters.json`. Declared as text, an API key pasted here sat on disk
      // in the clear and was echoed back on every read.
      type: 'password',
      valueShape: 'json-object',
      required: false,
      placeholder: '{"Authorization": "Bearer xxx"}',
      description: 'JSON object of custom HTTP headers for outbound requests.',
      section: 'Outbound',
      helpMarkdown: `JSON object of custom HTTP headers sent with every outbound request. Example:

\`\`\`json
{
  "Authorization": "Bearer your-api-key",
  "X-Custom-Header": "value"
}
\`\`\`

Leave empty if no custom headers are needed.`,
    },
  ],
};

/**
 * Webhook adapter — sends each Relay message routed to its address to the
 * configured outbound URL.
 *
 * Outbound delivery uses the Node.js built-in `fetch` API.
 *
 * @example
 * ```ts
 * const adapter = new WebhookAdapter('github', {
 *   subject: 'relay.webhook.github',
 *   outbound: { url: 'https://myserver.com/relay-out', secret: 'outbound-secret-min-16' },
 * });
 *
 * await adapter.start(relay);
 * await adapter.deliver('relay.webhook.github', envelope);
 * ```
 */
export class WebhookAdapter extends BaseRelayAdapter {
  private readonly config: WebhookAdapterConfig;

  /**
   * A constructor call can bypass persisted/schema validation. Keep start and
   * outbound effects closed for any nonliteral webhook address.
   */
  private readonly invalidSubject: boolean;

  /**
   * Create a new WebhookAdapter instance.
   *
   * @param id - Unique adapter identifier (e.g., 'github', 'stripe')
   * @param config - The webhook's address and outbound settings, secret included
   * @param displayName - Human-readable name (defaults to `Webhook ({id})`)
   */
  constructor(id: string, config: WebhookAdapterConfig, displayName?: string) {
    // The address routes outbound messages to this adapter.
    super(id, config.subject, displayName ?? `Webhook (${id})`);
    this.config = config;
    this.invalidSubject = !isWebhookSubject(config.subject);
  }

  /**
   * Connect hook. This adapter has no connection to open; it refuses to start
   * on an address it cannot own.
   *
   * @param _relay - The RelayPublisher (stored by base class; unused here)
   */
  protected async _start(_relay: RelayPublisher): Promise<void> {
    if (this.invalidSubject) throw new Error(WEBHOOK_SERVER_SUBJECT_REFUSAL);
    this.logger.info('webhook adapter ready', { subject: this.config.subject });
  }

  /** Disconnect hook. Nothing to close. */
  protected async _stop(): Promise<void> {}

  /**
   * Deliver a Relay message to the configured outbound webhook URL.
   *
   * Signs the request with HMAC-SHA256 using the outbound secret.
   * Message format: `{timestamp}.{JSON.stringify(envelope.payload)}`
   *
   * @param _subject - The target subject (informational; URL is from config)
   * @param envelope - The relay envelope to deliver
   * @param _context - Optional adapter context (unused by this adapter)
   */
  async deliver(
    _subject: string,
    envelope: RelayEnvelope,
    _context?: AdapterContext
  ): Promise<DeliveryResult> {
    const startTime = Date.now();
    // Refuse traffic for an address the webhook cannot own.
    if (this.invalidSubject) {
      return { success: false, error: WEBHOOK_SERVER_SUBJECT_REFUSAL, durationMs: 0 };
    }
    const body = JSON.stringify(envelope.payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomUUID();
    const message = `${timestamp}.${body}`;

    const signature = crypto
      .createHmac('sha256', this.config.outbound.secret)
      .update(message)
      .digest('hex');

    try {
      const response = await fetch(this.config.outbound.url, {
        method: 'POST',
        // A redirect would carry the signed body and every custom header (an
        // `Authorization` among them) to an address nobody approved (DOR-3271).
        // A 3xx is answered as the failure it is, not followed.
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          'X-Signature': signature,
          'X-Timestamp': timestamp,
          'X-Nonce': nonce,
          // State the hop budget this message is travelling on, so a service
          // that passes it on can continue the chain rather than reset it.
          [HOP_COUNT_HEADER]: String(envelope.budget.hopCount),
          [MAX_HOPS_HEADER]: String(envelope.budget.maxHops),
          // The other two halves of the same budget. Sending only the hop
          // counter meant a service that answered every message got a fresh call
          // budget and a fresh hour on every lap — the hop guard stopped the
          // chain, but nothing bounded what it cost to get there, and nothing
          // bounded a chain that stayed under the hop limit forever.
          [CALL_BUDGET_HEADER]: String(envelope.budget.callBudgetRemaining),
          [EXPIRES_AT_HEADER]: String(envelope.budget.ttl),
          ...this.config.outbound.headers,
        },
        body,
      });

      if (!response.ok) {
        const error = `Outbound delivery failed: HTTP ${response.status}`;
        this.recordError(error);
        return { success: false, error, durationMs: Date.now() - startTime };
      }

      this.trackOutbound();
      return { success: true, durationMs: Date.now() - startTime };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.recordError(err);
      return { success: false, error, durationMs: Date.now() - startTime };
    }
  }
}
