/** Shared helpers for the WebhookAdapter test files: a secret and a configured adapter. */
import { WebhookAdapter } from '../webhook-adapter.js';

// --- Constants ---

export const SECRET = 'a-very-long-secret-at-least-16chars';
export const OUTBOUND_URL = 'https://example.com/webhook-receiver';

// --- Helpers ---

export function makeAdapter(opts?: {
  subject?: string;
  outboundUrl?: string;
  outboundSecret?: string;
}): WebhookAdapter {
  return new WebhookAdapter('test-webhook', {
    subject: opts?.subject ?? 'relay.webhook.test',
    outbound: {
      url: opts?.outboundUrl ?? OUTBOUND_URL,
      secret: opts?.outboundSecret ?? SECRET,
    },
  });
}
