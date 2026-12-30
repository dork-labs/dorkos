# Relay Adapters

External channel adapters bridge communication platforms (Telegram, webhooks, etc.) into the Relay subject hierarchy. This guide covers the adapter architecture, lifecycle, the adapter catalog and manifests, adapter-agent bindings, delivery observability, and patterns for building and testing custom adapters.

## Overview

Adapters implement the `RelayAdapter` plugin interface, which defines a contract for:

- **Inbound**: Converting messages from external channels into Relay envelopes published to specific subjects
- **Outbound**: Converting Relay envelopes into external channel messages

Relay is the delivery engine, not the record. Under ADR `261017-211859` the conversation log is the record; Relay's Maildir store, described under "Adapter Delivery Observability", carries delivery only, takes nothing new, and retires.

The adapter is responsible for:

1. Connecting to and authenticating with the external service
2. Normalizing messages into a common format (e.g., `StandardPayload`)
3. Registering Relay endpoints so agents can receive notifications
4. Handling lifecycle transitions gracefully (startup, shutdown, hot-reload)
5. Recording status and error telemetry

## RelayAdapter Interface

The core contract that all adapters must implement:

```typescript
interface RelayAdapter {
  readonly id: string; // Unique identifier
  readonly subjectPrefix: string | readonly string[]; // Subject prefix(es) (e.g. 'relay.human.telegram')
  readonly displayName: string; // Human-readable name

  start(relay: RelayPublisher): Promise<void>; // Connect and register
  stop(): Promise<void>; // Disconnect gracefully
  deliver(
    subject: string,
    envelope: RelayEnvelope,
    context?: AdapterContext
  ): Promise<DeliveryResult>; // Send outbound message
  startsAgentTurns?(subject: string): boolean; // Required in practice if this adapter runs agent turns (turn ceiling)
  getStatus(): AdapterStatus; // Current runtime status
  testConnection?(): Promise<{ ok: boolean; error?: string; botUsername?: string }>; // Optional lightweight credential check
  deliverPrivateNotification?(
    subject: string,
    text: string,
    authorizeDispatch: () => boolean
  ): Promise<PrivateNotificationResult>; // Optional private single-text send, no queue copy, no retry
}
```

The source of truth is `RelayAdapter` in `packages/relay/src/types.ts`; read its TSDoc before implementing.

### Properties

| Property        | Type                        | Purpose                                                                                                                                                                                                                    |
| --------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`            | string                      | Unique adapter ID (e.g., `'telegram'`, `'webhook-github'`) used for storage and lifecycle management. Multiple adapter instances can exist; the ID disambiguates them.                                                     |
| `subjectPrefix` | string \| readonly string[] | The Relay subject prefix(es) this adapter handles (e.g., `'relay.human.telegram'`). Can be an array for adapters that handle multiple prefixes. Used by AdapterRegistry to route outbound messages to the correct adapter. |
| `displayName`   | string                      | Human-readable name shown in adapter status UI (e.g., `'Telegram'`, `'Webhook (GitHub)'`). Useful when multiple Telegram adapters exist.                                                                                   |

### Methods

#### `start(relay: RelayPublisher): Promise<void>`

Called on adapter startup or hot-reload. Connects to the external service, registers Relay endpoints, and subscribes to signals.

**Requirements:**

- Must be idempotent — safe to call if already started
- Should throw if configuration is invalid (e.g., missing token)
- Should update status to `'connected'` on successful connection

**Typical implementation:**

```typescript
async start(relay: RelayPublisher): Promise<void> {
  if (this.bot !== null) return; // Already started

  this.relay = relay;
  this.status.state = 'starting';

  // Connect to external service
  this.bot = new Bot(this.config.token);

  // Subscribe to relay signals (e.g., typing indicators)
  this.signalUnsub = relay.onSignal(`${SUBJECT_PREFIX}.>`, (subject, signal) => {
    this.handleSignal(subject, signal);
  });

  this.status.state = 'connected';
}
```

#### `stop(): Promise<void>`

Called on adapter shutdown or during hot-reload before the new adapter is registered. Must drain in-flight messages and clean up all resources.

**Requirements:**

- Must be idempotent — safe to call if already stopped
- Should NOT throw; errors are logged and isolated
- Should unsubscribe from relay signals
- Should close external service connections

**Typical implementation:**

```typescript
async stop(): Promise<void> {
  if (this.bot === null) return; // Already stopped

  this.status.state = 'stopping';

  if (this.signalUnsub) {
    this.signalUnsub();
    this.signalUnsub = null;
  }

  try {
    if (this.config.mode === 'polling') {
      await this.bot.stop();
    }
  } catch (err) {
    this.recordError(err);
  } finally {
    this.bot = null;
    this.relay = null;
    this.status.state = 'disconnected';
  }
}
```

#### `deliver(subject: string, envelope: RelayEnvelope, context?: AdapterContext): Promise<DeliveryResult>`

Called by RelayCore when a published message matches this adapter's `subjectPrefix`. Extracts the message content from the envelope and sends it via the external channel. The optional `AdapterContext` provides rich context about the delivery target (e.g., Mesh agent manifest, trace context).

**Requirements:**

- Should extract the chat/channel identifier from the subject
- Should handle outbound message formatting and size limits
- Should return `{ success: true, durationMs }` on success or `{ success: false, error, durationMs }` on failure

**Typical implementation:**

```typescript
async deliver(subject: string, envelope: RelayEnvelope, _context?: AdapterContext): Promise<DeliveryResult> {
  const start = Date.now();
  const chatId = extractChatIdFromSubject(subject);
  const content = extractContent(envelope.payload);

  try {
    await this.externalService.send(chatId, content);
    this.status.messageCount.outbound++;
    return { success: true, durationMs: Date.now() - start };
  } catch (err) {
    this.recordError(err);
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message, durationMs: Date.now() - start };
  }
}
```

#### `getStatus(): AdapterStatus`

Returns a snapshot of the adapter's current runtime state. Used by the client to display adapter health in the UI.

**Result type:**

```typescript
type AdapterStatus = Pick<
  SharedAdapterStatus,
  'state' | 'messageCount' | 'errorCount' | 'lastError' | 'lastErrorAt' | 'startedAt'
> & {
  queuedMessages?: number; // Agents with queued messages pending delivery
};
```

`SharedAdapterStatus` is defined in `@dorkos/shared/relay-schemas`. The `id`, `type`, and `displayName` fields are added by `AdapterManager` when building catalog entries — adapters only track runtime state.

**Implementation:**

```typescript
getStatus(): AdapterStatus {
  return { ...this.status }; // Return a shallow copy to prevent mutation
}
```

#### `testConnection?(): Promise<{ ok: boolean; error?: string; botUsername?: string }>`

Optional method for lightweight credential validation without starting the full adapter lifecycle. When present, `AdapterManager.testConnection()` calls this instead of the heavier `start()`/`stop()` cycle. This avoids side effects like Telegram's 409 Conflict error when a polling session lingers. A bot-backed adapter may return `botUsername` so the UI can name the bot it reached.

If absent, `AdapterManager` falls back to creating a temporary adapter instance and calling `start()`/`stop()` to test connectivity.

#### `startsAgentTurns?(subject: string): boolean`

Says whether delivering this subject starts an agent turn (DOR-791). The publish pipeline's turn ceiling asks it at dispatch. An adapter that never runs turns (Telegram, Slack, a webhook) can leave it out and is treated as free. **An adapter that does run turns must implement it**: a silent adapter falls back to the shipped turn-running prefixes (`relay.agent.*`, `relay.system.tasks.*`), so a turn-running adapter on a new prefix would go uncounted.

#### `deliverPrivateNotification?(subject, text, authorizeDispatch): Promise<PrivateNotificationResult>`

Optional. Sends one private text with no durable payload copy and no transport retry, for connector event notices. It must call `authorizeDispatch()` as the final check before the network send and return `{ state: 'delivered', receiptId }`, `{ state: 'refused' }` or `{ state: 'outcome_unknown' }`. `AdapterRegistry.deliverPrivateNotification()` refuses for an adapter that does not implement it. The Telegram and Slack adapters do.

## Subject Hierarchy

Adapters publish inbound messages to subjects following these conventions:

### Human Channels

- **Telegram DMs**: `relay.human.telegram.{chatId}`
- **Telegram Groups**: `relay.human.telegram.group.{chatId}`
- **Slack DMs**: `relay.human.slack.{userId}`
- **Slack Channels**: `relay.human.slack.channel.{channelId}`

### Webhooks

- **Generic Webhook**: `relay.webhook.{name}` (the `subject` from config, which routes outbound messages to it)
- **GitHub**: `relay.webhook.github`

The address is configurable per adapter instance, allowing multiple webhook adapters to coexist; two webhooks may not hold nesting addresses (`adapterPrefixesConflict`). A webhook only sends: it is never an inbound sender (spec `one-wake-and-watchers` §10.6).

## Adapter Lifecycle

The adapter follows a simple state machine managed by AdapterRegistry:

```
                    +
                    | register()
                    v
  +---------+    start()    +----------+
  |         |  <--------->  |          |
  | stopped |               | running  |
  |         |  <--------->  |          |
  +---------+    stop()     +----------+
                    ^
                    | unregister() or shutdown()
                    +
```

### Hot-Reload Sequence

When a configuration change requires restarting an adapter:

1. **New adapter is created** (different instance, same ID)
2. **`registry.register(newAdapter)`** is called
3. Inside `register()`:
   - `newAdapter.start(relay)` is called first
   - If successful, the new adapter is swapped into the registry
   - The old adapter's `stop()` is called (non-blocking)
   - If the new adapter fails to start, the old adapter stays active

This ensures zero-downtime restarts — the new adapter is already handling messages before the old one is shut down.

### Implementation Pattern

To support hot-reload, both `start()` and `stop()` must be idempotent. Common pattern:

```typescript
private isRunning = false;

async start(relay: RelayPublisher): Promise<void> {
  if (this.isRunning) return; // Already started

  this.isRunning = true;
  this.relay = relay;
  // ... connect and initialize
}

async stop(): Promise<void> {
  if (!this.isRunning) return; // Already stopped

  this.isRunning = false;
  // ... disconnect
}
```

## Config File Format

Adapter configurations are persisted in `~/.dork/relay/adapters.json`:

```json
{
  "adapters": [
    {
      "id": "my-telegram",
      "type": "telegram",
      "enabled": true,
      "config": {
        "token": "123456:ABC...",
        "mode": "polling"
      }
    },
    {
      "id": "github-webhook",
      "type": "webhook",
      "enabled": false,
      "config": {
        "subject": "relay.webhook.github",
        "outbound": {
          "url": "https://myserver.com/relay-out",
          "secret": "outbound-secret-min-16",
          "headers": { "Authorization": "Bearer token" }
        }
      }
    }
  ]
}
```

### Schema

```typescript
interface AdapterConfig {
  id: string; // Unique adapter ID
  type: 'telegram' | 'webhook' | 'slack' | 'claude-code' | 'plugin'; // Adapter type
  enabled: boolean; // Whether this adapter should be running
  plugin?: PluginSource; // Required when type is 'plugin'
  config: TelegramAdapterConfig | WebhookAdapterConfig | Record<string, unknown>; // Type-specific config
}

interface TelegramAdapterConfig {
  token: string; // Telegram bot token
  mode: 'polling' | 'webhook'; // Update delivery mode
  webhookUrl?: string; // Required if mode is 'webhook'
  webhookPort?: number; // Optional, defaults to 8443
  respondMode: RespondMode; // When to answer in groups; defaults to 'thread-aware'
}

interface WebhookAdapterConfig {
  subject: string; // Its own address under relay.webhook., which routes outbound messages to it
  outbound: {
    url: string; // URL to POST outbound messages to
    secret: string; // HMAC-SHA256 secret for signing
    headers?: Record<string, string>; // Custom headers to include
  };
}
```

The config is loaded by `AdapterManager` and watched for changes. When modified, adapters are hot-reloaded via the registry.

A webhook entry saved in the old shape, with an `inbound` part, is rewritten once on load: `inbound.subject` becomes `subject` and the rest of `inbound`, its secret included, is dropped (`services/relay/config-rewrites/webhook-config-rewrite.ts`).

## Built-in Adapters

### TelegramAdapter

Bridges Telegram chats into the Relay subject hierarchy using the Telegram Bot API via grammy.

**Subject Convention:**

- DMs: `relay.human.telegram.{chatId}`
- Groups: `relay.human.telegram.group.{chatId}`

**Inbound:**

Receives Telegram messages via polling or webhook. Normalizes them into `StandardPayload`:

```typescript
interface StandardPayload {
  content: string;
  senderName: string;
  channelName?: string; // Group/channel name
  channelType: 'dm' | 'group';
  responseContext: {
    platform: 'telegram';
    maxLength: number; // 4096 for Telegram
    supportedFormats: string[];
    instructions: string;
    formattingInstructions: string; // Telegram-specific formatting rules for agent system prompts
  };
  platformData: {
    chatId: number;
    messageId: number;
    chatType: string;
    fromId?: number;
    username?: string;
  };
}
```

**Bot-loop guard:**

Any inbound message whose sender is a bot (`from.is_bot`) is dropped before it
reaches the relay, including the adapter's own account. This is a mechanism, not
a setting: it runs before every configurable gate, no config field reaches it,
and `respondMode: 'always'` does not switch it off. Two DorkOS-driven bots in one
group otherwise answer each other without end, and no prompt can prevent that —
a loop is a property of the whole conversation, while each agent only sees its
own turn (`.claude/rules/room-conduct.md`, ADR `260726-170127`, DOR-619).

The one carve-out is an **anonymous group admin**, who is a person. Telegram
routes their message through a service bot account, so `from.is_bot` is `true`
and the guard would otherwise drop a human. They are identified by `sender_chat`
matching the chat itself, which the Bot API documents as "the supergroup itself
for messages sent by its anonymous administrators" (and documents `from` as "a
fake sender user" in that case). They are carved out of the guard and then gated
like any other person by the respond mode below, not waved through.

Deliberately **not** keyed on the service account's numeric id (`1087968824`):
that value is widely repeated but appears nowhere in the Bot API reference or in
`@grammyjs/types`, so it is folklore, and a loop-prevention branch should not
rest on it. `sender_chat` is documented, is set server-side so no bot can forge
it, and is narrower.

**What stays dropped, and knowingly:** a message posted on behalf of a _channel_
arrives from Telegram's `Channel_Bot` service account with `sender_chat` set to
that channel rather than to this chat, so it does not match the carve-out. This
covers both a linked channel's posts auto-forwarded into its discussion group and
a person posting to the group under a channel identity. The first is automation
and should be ignored. The second is a person, and ignoring them is a real cost —
accepted because the alternative is keying on undocumented account ids, and
because they can always speak as themselves. Revisit if it bites someone.

**Respond Modes:**

The `respondMode` field controls when the bot answers in a group or supergroup.
Private chats are always answered. Same three values as Slack, from the same
shared enum, so the two adapters cannot drift on what they mean:

| Mode           | Behavior in a group                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `thread-aware` | Answers when the message names the bot, and when it replies to a message the bot sent. **Default.** |
| `mention-only` | Answers only when the message names the bot.                                                        |
| `always`       | Answers every message in the group. This is what the adapter did unconditionally before DOR-619.    |

"Names the bot" means a `@botname` mention, a `/command@botname`, or a
`text_mention` entity carrying the bot's user id. Telegram's entity offsets are
used rather than a substring scan, so a handle inside a URL or code span does not
count.

A Telegram integration created before this field existed picks up the
`thread-aware` default like a new one. There is deliberately no carry-forward to
`always` (unlike `dmPolicy` in `services/relay/safe-defaults.ts`): answering
every message in every group was the bug, not a setting anyone chose.

**Outbound:**

Sends Relay envelopes as Telegram messages. Truncates content to Telegram's 4096-character limit.

**Typing indicator:**

Telegram's `sendChatAction('typing')` is driven by the turn, never by a message
arriving. The first runtime event delivered for a chat starts the loop (refreshed
every 4s, under Telegram's 5s expiry). It stops on `done`, on an `error`, on any
of `BLOCKING_INTERACTION_EVENT_TYPES` (the same three the session projector folds
into lifecycle `blocked` — the agent is waiting on a person, not working), and on
a plain finished reply.

There is no cap on how long a turn may type. There is a bound on how long it may
type **unobserved**: `TYPING_INACTIVITY_MS` (60s) of stream silence stops the
loop, because a terminal is not guaranteed (the upstream `done` publish is
best-effort, and a stalled stream may never emit one) and one lost terminal
would otherwise type at a chat forever. Every event restates the bound, so a
turn that keeps reporting in is never cut (`meta/agent-etiquette.md` E16/E16a).

`handleTypingSignal` keeps the adapter's `relay.human.telegram.>` signal
subscription as the seam for lifecycles the outbound stream cannot see — a
room-bridged chat would arrive there and drive the same single loop. Nothing on
the relay bus emits `typing` signals today.

**Modes:**

- **Polling** (non-blocking): grammy's long-polling runs in the background. Idempotent and simple; suitable for development and low-volume bots.
- **Webhook** (production): Opens a node:http server listening on a configured port. Requires ngrok or a public URL; more resource-efficient at scale.

**Example Configuration:**

```json
{
  "id": "telegram",
  "type": "telegram",
  "enabled": true,
  "config": {
    "token": "123456:ABC...",
    "mode": "polling"
  }
}
```

### SlackAdapter

Bridges Slack workspaces into the Relay subject hierarchy using Socket Mode (no public URL required). Supports real-time streaming responses, threading, and typing indicators.

**Subject Convention:**

- DMs: `relay.human.slack.{channelId}` (D-prefix channels)
- Groups/Channels: `relay.human.slack.group.{channelId}` (C/G-prefix channels)

**Respond Modes:**

The `respondMode` config field controls when the bot responds in channels (DMs are always responded to unless restricted by `dmPolicy`):

| Mode           | Behavior                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `thread-aware` | Responds to @mentions and replies in threads the bot has already participated in. Default since v0.21. Most channel-friendly mode. |
| `mention-only` | Responds only when explicitly @mentioned. Ignores thread replies.                                                                  |
| `always`       | Responds to every message in every channel. Use with caution in shared channels.                                                   |

**DM Access Control:**

The `dmPolicy` field controls who can DM the bot:

| Policy      | Behavior                                                                           |
| ----------- | ---------------------------------------------------------------------------------- |
| `open`      | Any Slack user can DM the bot.                                                     |
| `allowlist` | Only user IDs listed in `dmAllowlist` can DM the bot. Others are ignored. Default. |

**Channel Overrides:**

The `channelOverrides` field allows per-channel configuration that overrides global settings:

```json
{
  "channelOverrides": {
    "C12345": { "respondMode": "always" },
    "C67890": { "enabled": false }
  }
}
```

Each override can set `enabled` (boolean) and/or `respondMode` for that specific channel. Channels with `enabled: false` are completely ignored.

**Event Deduplication:**

Inbound events are deduplicated by `event_id` using an LRU set (500 entries, 5-minute TTL). This prevents duplicate processing when Slack retries event delivery.

**Auth Failure Handling:**

When the Slack API returns a fatal authentication error (`invalid_auth`, `token_revoked`, `not_authed`, `missing_scope`, `app_uninstalled`, `account_inactive`, `team_access_not_granted`), the adapter stops itself immediately instead of retrying in a loop.

**Inbound:**

Receives Slack messages via Socket Mode (`message` and `app_mention` events). Skips bot messages, file shares, and edits. Normalizes into `StandardPayload`:

```typescript
interface StandardPayload {
  content: string; // Message text (capped at 32 KB)
  senderName: string; // Display name (cached, 1h TTL)
  channelName?: string; // Channel name for groups (cached, 1h TTL)
  channelType: 'dm' | 'group';
  responseContext: {
    platform: 'slack';
    maxLength: number; // 4000 for Slack
    supportedFormats: string[]; // ['text', 'mrkdwn']
    instructions: string;
    formattingInstructions: string; // Slack-specific formatting rules for agent system prompts
  };
  platformData: {
    channelId: string;
    userId: string;
    ts: string; // Message timestamp (used for threading)
    threadTs?: string;
    teamId?: string;
  };
}
```

**Outbound:**

Supports two delivery modes controlled by the `streaming` config field:

| Mode               | Behavior                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Streaming (`true`) | Posts initial message on first `text_delta`, then updates via `chat.update` every 1 second. Final update on `done`. |
| Buffered (`false`) | Accumulates text in memory, posts once on `done`. Reduces API quota usage.                                          |

All bot responses thread under the original inbound message, using the envelope's `platformData.threadTs` (already in a thread) or `platformData.ts` (the message's own Slack timestamp). Messages exceeding Slack's 4000-character limit are split into multiple chunks (at paragraph or sentence boundaries) and sent sequentially with a 1.1-second delay between chunks for rate limiting.

**Working Indicator** (`typingIndicator`, key and shape unchanged):

| Mode       | Behavior                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------- |
| `reaction` | `:eyes:` on the trigger message from the claim to the terminal (`adapters/slack/presence.ts`) |
| `none`     | No visual feedback, and zero `reactions.*` / `assistant.*` calls                              |

Default is `reaction` (changed from `none` in v0.21).

The indicator is driven by the **claim** — the first runtime event of a real
turn arriving at `deliver()` — never by message receipt, which is the same rule
the Telegram loop follows and the one `.claude/rules/room-conduct.md` and E16a
state. Inbound only queues the trigger message (FIFO, per channel) so the claim
knows what to mark; a message nobody picks up is never marked. A turn that
pauses on an approval or a question takes its mark down and keeps its binding,
so the resume re-marks the same message rather than the next person's.

Slack has one surface with a status line of its own — the AI-assistant split
panel, via `assistant.threads.setStatus`. That mapping is implemented and
self-gating (a workspace that has not enabled Agents & AI Apps never sends
`assistant_thread_started`, so every thread falls back to the reaction), but it
is **unverified end to end**: our documented install tells operators NOT to
enable that feature, and the default app manifest ships neither the
`assistant:write` scope nor the event subscription it would need. Do not claim
it works in user-facing copy until somebody has run it against a real Slack app
with the feature on.

**Thread Participation Tracking:**

The adapter maintains an LRU map (1000 entries, 24h TTL) of threads the bot has participated in. When `respondMode` is `thread-aware`, the bot responds to replies in these tracked threads even without an @mention. Participation is recorded whenever the bot sends a message to a thread.

**Connection:**

Uses `@slack/bolt` with `socketMode: true`. No public URL or ngrok required — connects outbound to Slack's WebSocket. Validates credentials via `testConnection()` before starting.

**Example Configuration:**

```json
{
  "id": "slack",
  "type": "slack",
  "enabled": true,
  "config": {
    "botToken": "xoxb-...",
    "appToken": "xapp-...",
    "signingSecret": "abc123...",
    "streaming": true,
    "typingIndicator": "reaction",
    "respondMode": "thread-aware",
    "dmPolicy": "open",
    "channelOverrides": {
      "C_PROJECT": { "respondMode": "always" },
      "C_NOISY": { "enabled": false }
    }
  }
}
```

### WebhookAdapter

Sends Relay messages out as HMAC-SHA256-signed HTTP posts. It takes no incoming posts: outside events come in through a connection's events instead (spec `one-wake-and-watchers` §10.6).

**Outbound:**

Each message routed to the webhook's `subject` is POSTed to the configured outbound URL, signed with the outbound secret. Redirects are never followed.

**Signature Format (Stripe-style):**

```
Message = {timestamp}.{body}
Signature = HMAC-SHA256(Message, secret)
```

Request headers:

```
X-Timestamp: {unix_seconds}
X-Signature: {hex_encoded_signature}
X-Nonce: {uuid}
```

Each request also states the hop budget it travels on (`X-Relay-Hop-Count`, `X-Relay-Max-Hops`, `X-Relay-Call-Budget`, `X-Relay-Expires-At`).

**Example Configuration:**

```json
{
  "id": "github",
  "type": "webhook",
  "enabled": true,
  "config": {
    "subject": "relay.webhook.github",
    "outbound": {
      "url": "https://myserver.com/relay/github",
      "secret": "outbound-webhook-secret",
      "headers": {}
    }
  }
}
```

## Testing Adapters

### Mock Adapter Factory

The `createMockAdapter()` factory from `@dorkos/test-utils` provides a fully stubbed adapter for testing:

```typescript
import { createMockAdapter } from '@dorkos/test-utils';
import { vi } from 'vitest';

const mockAdapter = createMockAdapter({
  id: 'test-telegram',
  subjectPrefix: 'relay.human.telegram',
  displayName: 'Test Telegram',
});

// All methods are vi.fn() stubs
expect(mockAdapter.start).toHaveBeenCalledWith(relay);
```

### Testing Adapter Lifecycle

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TelegramAdapter } from '@dorkos/relay';
import { createMockPublisher } from '@dorkos/test-utils';

describe('TelegramAdapter', () => {
  let adapter: TelegramAdapter;
  let relay: ReturnType<typeof createMockPublisher>;

  beforeEach(() => {
    relay = createMockPublisher();
    adapter = new TelegramAdapter('test-tg', {
      token: 'test-token',
      mode: 'polling',
    });
  });

  it('starts and connects successfully', async () => {
    await adapter.start(relay);

    const status = adapter.getStatus();
    expect(status.state).toBe('connected');
  });

  it('is idempotent on start', async () => {
    await adapter.start(relay);
    await adapter.start(relay); // Should return immediately

    const status = adapter.getStatus();
    expect(status.state).toBe('connected');
  });

  it('stops gracefully', async () => {
    await adapter.start(relay);
    await adapter.stop();

    const status = adapter.getStatus();
    expect(status.state).toBe('disconnected');
  });
});
```

### Testing Message Delivery

```typescript
it('delivers outbound messages', async () => {
  await adapter.start(relay);

  const envelope = {
    messageId: 'msg-1',
    subject: 'relay.human.telegram.123',
    payload: { content: 'Hello from Relay!' },
  };

  await adapter.deliver('relay.human.telegram.123', envelope);

  const status = adapter.getStatus();
  expect(status.messageCount.outbound).toBe(1);
});
```

## Security Considerations

### HMAC-SHA256 for Webhooks

Always use HMAC-SHA256 (not MD5 or SHA1) for webhook signature verification:

```typescript
const signature = crypto.createHmac('sha256', secret).update(message).digest('hex');
```

### Timing-Safe Comparison

**Never use string equality** for signature verification. Always use `crypto.timingSafeEqual`:

```typescript
// WRONG ❌
if (received === expected) return true;

// CORRECT ✅
if (crypto.timingSafeEqual(received, expected)) return true;
```

String equality is vulnerable to timing-based signature oracle attacks where an attacker can recover the signature byte-by-byte by measuring response times.

### Timestamp Windows

Webhook signatures should include a timestamp to prevent replay attacks:

```typescript
const now = Date.now() / 1000;
const ts = Number(headers['x-timestamp']);

// Reject if older than ±300 seconds (5 minutes)
if (Math.abs(now - ts) > 300) {
  return { ok: false, error: 'Timestamp expired' };
}
```

### Nonce Tracking

Track and reject duplicate nonces within the timestamp window:

```typescript
const nonceKey = `${adapterId}:${nonce}`;
if (this.nonceMap.has(nonceKey)) {
  return { ok: false, error: 'Nonce already seen (replay)' };
}
this.nonceMap.set(nonceKey, Date.now() + 24 * 60 * 60 * 1000); // 24h TTL
```

### Secret Rotation

Support dual-secret rotation to allow zero-downtime secret updates:

```typescript
// Try current secret first
if (signatureMatches(message, signature, currentSecret)) return true;

// Fall back to previous secret (during rotation window)
if (previousSecret && signatureMatches(message, signature, previousSecret)) {
  return true;
}

return false;
```

### Never Log Secrets

Never include secrets in logs or error messages:

```typescript
// WRONG ❌
console.log('Token:', this.config.token);
logger.info(`Connected to Telegram: ${this.config.token}`);

// CORRECT ✅
logger.info('Connected to Telegram');
console.error(`Authentication failed (token length: ${this.config.token.length})`);
```

## Adapter Catalog

Every adapter type exposes an `AdapterManifest` that describes its identity, configuration shape and setup guidance. The catalog is the authoritative source for the adapter setup UI (dynamic config forms, the setup wizard, adapter browsing) and for API consumers that need to discover available adapter types. The schemas are `AdapterManifestSchema`, `ConfigFieldSchema` and `CatalogEntrySchema` in `packages/shared/src/relay-adapter-schemas.ts` (re-exported from `@dorkos/shared/relay-schemas`).

### AdapterManifest reference

| Field               | Type                 | Required | Description                                                                           |
| ------------------- | -------------------- | -------- | ------------------------------------------------------------------------------------- |
| `type`              | `string`             | Yes      | Adapter type identifier (e.g., `'telegram'`, `'webhook'`, `'claude-code'`)            |
| `displayName`       | `string`             | Yes      | Human-readable name shown in the UI                                                   |
| `description`       | `string`             | Yes      | Short description of what this adapter does                                           |
| `iconId`            | `string`             | No       | Brand icon id from `@dorkos/icons` (e.g., `'telegram'`)                               |
| `category`          | `AdapterCategory`    | Yes      | One of `'messaging'`, `'automation'`, `'internal'`, `'custom'`                        |
| `docsUrl`           | `string` (URL)       | No       | Link to external documentation                                                        |
| `builtin`           | `boolean`            | Yes      | Whether this adapter ships with DorkOS                                                |
| `configFields`      | `ConfigField[]`      | Yes      | Ordered configuration field definitions (see below)                                   |
| `setupSteps`        | `AdapterSetupStep[]` | No       | Ordered steps for a multi-step setup wizard                                           |
| `setupInstructions` | `string`             | No       | Markdown instructions rendered above the config form                                  |
| `setupGuide`        | `string`             | No       | Full setup guide markdown, rendered in a side-panel Sheet                             |
| `multiInstance`     | `boolean`            | No       | Whether multiple instances of this type can coexist (default `false`)                 |
| `deprecated`        | `boolean`            | No       | Hides the type from the "Add" catalog; existing instances keep working                |
| `apiVersion`        | `string`             | No       | Relay adapter API version the adapter targets (see [API Versioning](#api-versioning)) |
| `actionButton`      | `{ label, url }`     | No       | Deep-link button shown in the Configure step banner (e.g., open @BotFather)           |

- `multiInstance: true` lets the user create several instances (e.g., several webhook endpoints). When false, one instance per type. Every piece of state in a multi-instance adapter must be instance-scoped (see [Instance-Scoped State](#instance-scoped-state)).
- `setupSteps` groups config fields into an ordered wizard flow; each `AdapterSetupStep` is `{ stepId, title, description?, fields }`, where `fields` lists `configField.key` values.
- `setupGuide` is loaded from the adapter's `docs/setup.md` for built-in adapters, or supplied inline by plugin adapters (see [Adapter Documentation](#adapter-documentation)).

Example (abridged from `packages/relay/src/adapters/telegram/telegram-adapter.ts`):

```typescript
export const TELEGRAM_MANIFEST: AdapterManifest = {
  type: 'telegram',
  displayName: 'Telegram',
  description: 'Send and receive messages via a Telegram bot.',
  iconId: 'telegram',
  category: 'messaging',
  docsUrl: 'https://core.telegram.org/bots',
  builtin: true,
  multiInstance: false,
  configFields: [
    { key: 'token', label: 'Bot Token', type: 'password', required: true },
    {
      key: 'mode',
      label: 'Receiving Mode',
      type: 'select',
      required: true,
      default: 'polling',
      options: [
        { label: 'Long Polling', value: 'polling' },
        { label: 'Webhook', value: 'webhook' },
      ],
    },
    {
      key: 'webhookUrl',
      label: 'Webhook URL',
      type: 'url',
      required: true,
      showWhen: { field: 'mode', equals: 'webhook' },
    },
  ],
};
```

### ConfigField reference

Each `ConfigField` defines one configuration input; the UI renders the form control from `type`.

| Field              | Type                          | Required | Description                                                              |
| ------------------ | ----------------------------- | -------- | ------------------------------------------------------------------------ |
| `key`              | `string`                      | Yes      | Dot-notation config path (e.g., `'token'`, `'outbound.url'`)             |
| `label`            | `string`                      | Yes      | Human-readable label                                                     |
| `type`             | `ConfigFieldType`             | Yes      | Input control type (see below)                                           |
| `required`         | `boolean`                     | Yes      | Whether the field must have a value                                      |
| `default`          | `string \| number \| boolean` | No       | Default value                                                            |
| `placeholder`      | `string`                      | No       | Placeholder text for text-like inputs                                    |
| `description`      | `string`                      | No       | Help text shown below the input                                          |
| `options`          | `ConfigFieldOption[]`         | No       | `{ label, value }` pairs, required for `select`                          |
| `section`          | `string`                      | No       | Group label; the UI renders section headers and groups fields under them |
| `showWhen`         | `{ field, equals }`           | No       | Conditional visibility based on another field's value                    |
| `pattern`          | `string`                      | No       | Regex for client-side blur validation; pair with `patternMessage`        |
| `patternMessage`   | `string`                      | No       | Message shown when `pattern` fails                                       |
| `visibleByDefault` | `boolean`                     | No       | For `password` fields: show the value in plaintext by default            |
| `displayAs`        | `'radio-cards'`               | No       | Render `select` options as selectable cards instead of a dropdown        |
| `helpMarkdown`     | `string`                      | No       | Markdown shown in a collapsible disclosure below the field               |
| `valueShape`       | `'id-list' \| 'json-object'`  | No       | How a `textarea`'s text maps to the stored value; omit for plain text    |

Field types: `text`, `password`, `number`, `boolean` (toggle), `select` (needs `options`), `textarea` (longer text or JSON, see `valueShape`), `url`.

**Conditional visibility.** A field with `showWhen: { field: 'mode', equals: 'webhook' }` is hidden entirely unless `mode` equals `'webhook'`, and its `required` check is enforced only while it is visible.

**Password fields are secrets.** `maskSensitiveFields()` (`apps/server/src/services/relay/adapter-config.ts`) replaces their values with the `'***'` sentinel (`SECRET_MASK`) in every API response. On a partial update, a password field that arrives omitted or still masked is discarded, so the real secret on disk is preserved (`mergeWithPasswordPreservation`).

### Built-in adapter manifests

Manifests are static constants beside each adapter and are registered automatically on server startup.

| Manifest               | File                                                             | Category     | Multi-instance | Notes                                                                                                            |
| ---------------------- | ---------------------------------------------------------------- | ------------ | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `TELEGRAM_MANIFEST`    | `packages/relay/src/adapters/telegram/telegram-adapter.ts`       | `messaging`  | No             | `token`, `mode` (polling/webhook), conditional `webhookUrl` and `webhookPort`                                    |
| `SLACK_MANIFEST`       | `packages/relay/src/adapters/slack/slack-manifest.ts`            | `messaging`  | Yes            | Bot, app and signing secrets, streaming, `typingIndicator`, reply and DM policies, allowlists; multi-step wizard |
| `WEBHOOK_MANIFEST`     | `packages/relay/src/adapters/webhook/webhook-adapter.ts`         | `automation` | Yes            | `subject`, then the "Outbound" section                                                                           |
| `CLAUDE_CODE_MANIFEST` | `packages/relay/src/adapters/claude-code/claude-code-adapter.ts` | `internal`   | No             | Auto-configured: `maxConcurrent` (default 3), `defaultTimeoutMs` (default 300000)                                |

**Claude Code capacity is a waiting line, not a wall** (`capacity-hold.ts`, ADR `260819-034718`). A delivery that finds every `maxConcurrent` slot busy parks and starts when one frees. Bounds: `WAITING_PER_SLOT = 10` waiters per slot (30 by default), a hold ceiling of `min(defaultTimeoutMs, envelope TTL remaining)`, and a `HOLD_ANNOUNCE_AFTER_MS = 10_000` floor before the chat is told anything. The ceiling is **not** the ceiling on the blocking turn, which runs to its own envelope TTL (1 h default), so a hold can expire while the agent is still busy, and the held notice therefore promises no arrival. Only a delivery whose `replyTo` is a bridged human chat (`requiresInitiateConsent`) may be held: the publish pipeline marks these by setting `AdapterContext.onHeld`, and nothing else does. Awaited deliveries (Tasks dispatch, control messages) and detached-but-watched callers (the A2A executor at 120 s) keep the immediate `at_capacity` refusal, because holding one destroys its reply rather than delaying it.

### CatalogEntry

`GET /api/relay/adapters/catalog` returns `{ entries: CatalogEntry[], nextCursor }` a page at a time (`cursor`, `limit`), one entry per known adapter type, pairing the manifest with its configured instances so the UI can show "available types" and "running instances" in one view:

```typescript
interface CatalogEntry {
  manifest: AdapterManifest; // Static metadata and config field definitions
  instances: CatalogInstance[]; // Zero or more configured instances of this type
}

interface CatalogInstance {
  id: string;
  enabled: boolean;
  label?: string;
  status: AdapterStatus;
  config?: Record<string, unknown>; // Masked config (password fields replaced with '***')
}
```

Plugin manifests are registered when the plugin is first loaded (see [Dynamic Plugin Loading](#dynamic-plugin-loading)). The client reads it through `useAdapterCatalog` (`entities/relay`) and renders setup in `AdapterSetupWizard` (`features/relay`).

### Config updates and hot-reload

Two paths change a running adapter, and both converge on the same `register()`/`unregister()` lifecycle:

- **API:** `PATCH /api/relay/adapters/:id/config` calls `AdapterManager.updateConfig(id, patch)`, which merges the patch with password preservation (above) and restarts the adapter in place.
- **File:** `AdapterManager.initialize()` watches `~/.dork/relay/adapters.json` with chokidar. On an external edit, `reload()` stops adapters that were removed or disabled, starts newly enabled ones, and restarts any whose config changed.

## Dynamic Plugin Loading

Adapters can be loaded at runtime from npm packages or local files. The plugin loader (`packages/relay/src/adapter-plugin-loader.ts`) handles discovery and validation.

### Factory-Function Convention

A third-party adapter package must export a **default factory function** that accepts the adapter instance ID and a config object, and returns a `RelayAdapter` instance. It may also export a `getManifest()` function for catalog integration:

```typescript
// my-relay-adapter/index.ts (or main entry from package.json)
import type { RelayAdapter } from '@dorkos/relay';
import type { AdapterManifest } from '@dorkos/shared/relay-schemas';
import { RELAY_ADAPTER_API_VERSION } from '@dorkos/relay';

export default function createMyAdapter(id: string, config: Record<string, unknown>): RelayAdapter {
  return new MyAdapter(id, config);
}

export function getManifest(): AdapterManifest {
  return {
    type: 'my-adapter',
    displayName: 'My Adapter',
    description: 'Bridges My Platform into Relay',
    category: 'messaging',
    builtin: false,
    apiVersion: RELAY_ADAPTER_API_VERSION,
    multiInstance: true,
    configFields: [
      { key: 'apiKey', label: 'API Key', type: 'password', required: true },
      {
        key: 'region',
        label: 'Region',
        type: 'select',
        required: true,
        options: [
          { label: 'US', value: 'us' },
          { label: 'EU', value: 'eu' },
        ],
      },
    ],
  };
}
```

The `id` parameter is the adapter instance ID from the user's `adapters.json` configuration. The plugin loader passes `entry.id` and `entry.config` to the factory function.

If `getManifest()` is absent or fails validation, a minimal fallback manifest is generated automatically and the adapter still loads. Concretely: a returned manifest is validated with `AdapterManifestSchema.safeParse()`; a failure logs a warning and falls back, and a missing `getManifest()` gets a manifest with `category: 'custom'`, empty `configFields`, and the adapter ID as `displayName`.

### Plugin Config Entry

Add the adapter to `~/.dork/relay/adapters.json` with `"type": "plugin"` and a `plugin` source:

```json
{
  "adapters": [
    {
      "id": "my-adapter-1",
      "type": "plugin",
      "enabled": true,
      "plugin": { "package": "my-relay-adapter" },
      "config": { "apiKey": "sk-...", "region": "us" }
    },
    {
      "id": "local-dev",
      "type": "plugin",
      "enabled": true,
      "plugin": { "path": "./adapters/my-local-adapter.js" },
      "config": {}
    }
  ]
}
```

`plugin.package` is resolved via Node's module resolution relative to the process CWD. `plugin.path` is resolved relative to the directory containing `adapters.json` when the path is not absolute.

Loading errors are non-fatal: the failing adapter is skipped with a warning and remaining adapters continue to load.

## Adapter-Agent Bindings

The binding subsystem routes inbound adapter messages to specific Claude Code sessions — **or**, when a binding is bridged (chats-as-channels, spec `chats-as-channels` §5), into a room instead of a session. It consists of two services: `BindingStore` (persistence) and `BindingRouter` (runtime routing).

### BindingStore

Bindings are persisted in `~/.dork/relay/bindings.json` and hot-reloaded via chokidar when the file changes externally. The store is the source of truth for all routing decisions.

Each binding links one adapter instance to one agent working directory, or — when bridged — to a room:

```typescript
interface AdapterBinding {
  id: string; // UUID, assigned on creation
  adapterId: string; // Matches an adapter config id (e.g., 'my-telegram')
  agentId: string; // Agent identity ID for display purposes
  chatId?: string; // Optional: restrict to a specific chat/user ID
  channelType?: 'dm' | 'group'; // Optional: restrict to a channel type
  sessionStrategy: 'per-chat' | 'per-user' | 'stateless';
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'dontAsk' | 'bypassPermissions' | 'auto'; // Permission mode for sessions (default: 'default', the prompting mode, DOR-604; bindings older than the field are carried forward at 'acceptEdits' by services/relay/safe-defaults.ts)
  canInitiate: boolean; // Whether the adapter can start new conversations (default: false)
  canReply: boolean; // Whether the adapter can reply to messages (default: true); also the chats-as-channels consent-gate check once bridge: 'room' — see below
  canReceive: boolean; // Whether the adapter can receive inbound messages (default: true)
  bridge: 'off' | 'room'; // Chats-as-channels feature flag, per binding (default: 'off')
  roomId: string | null; // The room this binding is bridged to, set iff bridge === 'room'
  label: string; // Human-readable label shown in the UI
  createdAt: string; // ISO 8601 timestamp
  updatedAt: string; // ISO 8601 timestamp
}
```

**A bridged binding (`bridge: 'room'`) does not route to a Claude Code session at all.** `BindingRouter` hands the inbound message to `ChatBridgeIngest` instead, which writes it as a room post and stops — a terminal branch that never touches `sessionStrategy`'s session map (falling through to session resolution would run the turn twice from one message). Any agent turn on a bridged message is chosen by `RoomTriggerDispatcher` off the committed post, not by this router. See `docs/guides/bridged-channels.mdx` for the user-facing setup flow and `packages/shared/src/relay-adapter-schemas.ts` (`AdapterBindingSchema`) for the full field set. `canReply` predates bridging (it was persisted but unenforced), and the bridge's consent gate is the first code path that actually checks it before letting a reply out.

### Resolution Scoring (Most-Specific-First)

When an inbound message arrives from an adapter, `BindingStore.resolve()` picks the best matching binding using a scoring algorithm:

| Criteria matched                           | Score        |
| ------------------------------------------ | ------------ |
| adapterId + chatId + channelType           | 7            |
| adapterId + chatId                         | 5            |
| adapterId + channelType                    | 3            |
| adapterId only (wildcard / catch-all)      | 1            |
| explicit mismatch on chatId or channelType | 0 (excluded) |

The binding with the highest score is selected. If no binding matches, the message is dropped (no dead-letter — the adapter is simply not bound to any agent).

**Example:** Two bindings for the same Telegram adapter — one catch-all and one for a specific group — will correctly route group messages to the specific binding and DMs to the catch-all:

```json
[
  { "adapterId": "my-telegram", "sessionStrategy": "per-chat", "label": "default" },
  {
    "adapterId": "my-telegram",
    "chatId": "-1001234567890",
    "channelType": "group",
    "sessionStrategy": "per-user",
    "label": "project-team-group"
  }
]
```

### Session Strategies

The `sessionStrategy` field on each binding controls how Claude Code sessions are created for incoming messages:

| Strategy    | Behavior                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `per-chat`  | One persistent session per chat ID. All messages in the same chat reuse the same session. This is the default.                                         |
| `per-user`  | One persistent session per user (extracted from envelope metadata, falling back to chatId). Useful when the same user can message from multiple chats. |
| `stateless` | A fresh session is created for every inbound message. No session history is carried across messages.                                                   |

Session mappings for `per-chat` and `per-user` strategies are persisted to `~/.dork/relay/sessions.json` and restored on server restart. The map is capped at 10,000 entries with LRU eviction. Orphaned session entries (whose binding no longer exists) are removed on startup.

### BindingRouter

`BindingRouter` subscribes to `relay.human.>` and handles the routing pipeline:

1. Parse the inbound subject to extract `platformType` and `chatId` (e.g., `relay.human.telegram.123456` → `telegram`, `123456`)
2. Resolve platform type to an adapter instance ID via `resolveAdapterInstanceId()`
3. Call `BindingStore.resolve()` to find the best binding
4. **If the binding is bridged (`bridge === 'room'`), hand off to `ChatBridgeIngest.ingest()` and stop** — this is the terminal chats-as-channels branch; steps 5-6 below never run for it.
5. Otherwise, resolve or create a session ID based on the binding's `sessionStrategy`
6. Republish the payload to `relay.agent.{runtimeType}.{sessionId}` for `ClaudeCodeAdapter` to handle. The runtime segment comes from the session's own ownership row (`runtimeRegistry.getSessionRuntimeType`), which the binding subsystem writes when it creates the session — that segment is what routes the turn to the program the agent actually runs on (DOR-1614). A three-token `relay.agent.{sessionId}` subject is the legacy shape and runs on the adapter's default runtime. A mesh `relay.agent.{namespace}.{agentId}` subject — the shape an A2A or external MCP message to an agent arrives on — names an agent rather than a session, so the adapter asks the host through the `resolveTurnRuntimeType` seam the composition root wires: the conversation's recorded owner where it has one, and otherwise that agent's own manifest (DOR-1627); it falls back to the default runtime only when nothing resolved an agent directory. Nothing else records an owner for this shape, because a mesh endpoint creates no session — so a turn that produced something writes one itself, through the `bindSessionRuntime` seam, and editing the agent's manifest mid-conversation no longer moves the remaining turns to a program holding none of its transcript (DOR-1774). The write waits for a CONTENT event — words, thinking, a tool call, a result, a picture — not merely any event, because a turn that only failed still emits a terminal `done` and an `error`; a first turn that only reported "not signed in" therefore leaves no binding behind, and the operator's correction still takes effect. The predicate mirrors `isContentEvent` in the claude-code empty-stream guard (the relay package cannot import across into `apps/server`) and is pinned against it by `services/relay/__tests__/relay-content-event-parity.test.ts`.

Agent responses published back to `relay.human.*` subjects are detected by checking `envelope.from.startsWith('agent:')` and are skipped to prevent routing loops.

### Binding HTTP API

Binding endpoints are mounted under `/api/relay`. All of them are capabilities (`apps/server/src/services/relay/chat-routes/` and `setup-reads/`; the test probe is `relay.test_binding` in `services/relay/bus-doors/relay-address-doors.ts`, and claiming a chat is `relay.claim_chat` in `services/relay/claim-feed/claim-chat.ts`). A write that raises what a chat connection may do (a looser permission mode, starting chats, un-pausing, bridging, a wider or different target) waits for the owner to confirm it is them (DOR-4355). The reverse of each stays immediate. Relay is on by default; `DORKOS_RELAY_ENABLED=false` turns it off. When the binding subsystem is not initialized, these endpoints answer 503.

| Method   | Path                            | Description                                                  |
| -------- | ------------------------------- | ------------------------------------------------------------ |
| `GET`    | `/api/relay/bindings`           | List all bindings                                            |
| `POST`   | `/api/relay/bindings`           | Create a binding no wider than the defaults                  |
| `GET`    | `/api/relay/bindings/:id`       | Get one binding                                              |
| `PATCH`  | `/api/relay/bindings/:id`       | Change a binding in ways that do not widen it                |
| `POST`   | `/api/relay/bindings/widenings` | Widen, add wider or move a binding, after "Confirm it's you" |
| `DELETE` | `/api/relay/bindings/:id`       | Delete a binding (cleans up its orphaned session entries)    |
| `POST`   | `/api/relay/bindings/:id/tests` | Synthetic routing test probe (rate-limited, 10 a minute)     |

`chatId`, `channelType` and `label` are optional on create; `sessionStrategy` defaults to `'per-chat'`. Deleting a binding calls `BindingRouter.cleanupOrphanedSessions()`.

### Bindings in the UI

Bindings appear in the Mesh topology graph as `BindingEdge` components (`features/mesh/`) connecting adapter nodes to agent nodes. `BindingDialog` (`entities/binding/`) creates and edits them; the client hooks live in `entities/binding/` too.

## AdapterManager Dependency Injection

`AdapterManager` (`apps/server/src/services/relay/adapter-manager.ts`) accepts `AdapterManagerDeps` at construction time:

```typescript
interface AdapterManagerDeps {
  agentRuntimes?: Map<string, AgentRuntimeLike>; // Every runtime the relay may drive, keyed by type
  agentManager?: AgentRuntimeLike; // Deprecated single-runtime field; its compat wrap keys everything under 'claude-code'
  traceStore: TraceStoreLike; // Required — records delivery spans
  taskStore?: TasksStoreLike; // Optional — needed for ClaudeCodeAdapter task dispatching
  relayCore?: RelayCoreLike; // Optional — enables binding subsystem (BindingStore + BindingRouter)
  meshCore?: AdapterMeshCoreLike; // Optional — resolves agent CWD via getProjectPath(agentId)
  eventRecorder?: AdapterEventRecorder; // Optional — records adapter lifecycle events for the UI
  // …plus optional activity, credential, unclaimed-chat and rooms wiring; read the interface for the full list
}
```

**Pass `agentRuntimes`, never `agentManager`.** The composition root puts every registered runtime in that map, so an agent that runs on Codex or OpenCode answers a Telegram or Slack message on the program its manifest names (DOR-1614). The deprecated single-runtime field keys whatever it is given under `'claude-code'`, which is a lie in test mode and is why binding routing was once silently dead there.

When `relayCore` is omitted, `initialize()` skips binding subsystem setup and the binding API endpoints return 503. When `meshCore` is omitted, `AdapterContext` passed to `deliver()` contains no agent info.

## Adapter Delivery Observability

### Publish pipeline fan-out

`RelayCore.publish()` uses a unified fan-out: Maildir endpoints **and** adapter delivery are both attempted before any dead-letter decision, so adapter-only subjects (like `relay.agent.*`, handled by `ClaudeCodeAdapter`) receive messages even when no Maildir endpoint is registered. In order:

1. Envelope assembly (ID, timestamps, budget), subject validation and access control
2. Per-sender rate-limit check, before fan-out
3. Maildir delivery to every matching registered endpoint, in parallel
4. Adapter delivery, in parallel with Maildir delivery
5. Subscription handler dispatch for subjects with no registered Maildir endpoint, which is how `BindingRouter` intercepts `relay.human.*`
6. Dead-letter only when nothing matched
7. Trace span insertion (best-effort)

### Delivery timeout

`AdapterDelivery` (`packages/relay/src/adapter-delivery.ts`) treats two kinds of subject differently:

- **`relay.agent.*` subjects are detached.** The delivery is accepted immediately and the agent turn runs in the background, because a turn can run far longer than any publish should block. Genuine failures are dead-lettered, and a failed detached delivery can notify the reply inbox or the person's chat.
- **Every other subject is awaited** under `AdapterDelivery.TIMEOUT_MS` (120 s). On timeout the promise rejects and a `DeliveryResult` with `success: false` is returned.

### DeliveryResult

Adapters return a `DeliveryResult` from `deliver()`: `success`, plus optional `error`, `deadLettered`, `responseMessageId` and `durationMs` (`packages/relay/src/types.ts`). `RelayCore.publish()` surfaces it as `adapterResult` on its `PublishResult` when adapter delivery was attempted, beside the Maildir delivery counts. Adapter deliveries are also indexed in SQLite (`~/.dork/relay/index.db`) under the subject hash prefixed with `adapter:`, separate from Maildir endpoint entries.

## Using BaseRelayAdapter (Optional)

`BaseRelayAdapter` is an optional abstract base class that eliminates ~30 lines of boilerplate per adapter. Direct `RelayAdapter` implementation remains fully supported.

The base class handles:

- **Status initialization** -- `state: 'disconnected'`, message counts, error count
- **Start/stop idempotency** -- skip `start()` if already connected, skip `stop()` if already disconnected
- **Error recording** -- `recordError(err)` updates state, error count, and timestamps
- **Relay ref lifecycle** -- stores the `RelayPublisher` on start, clears it on stop
- **Status snapshots** -- `getStatus()` returns a shallow copy to prevent external mutation

Subclasses implement three methods:

| Method                                                          | Purpose                                   |
| --------------------------------------------------------------- | ----------------------------------------- |
| `protected _start(relay: RelayPublisher): Promise<void>`        | Connect to the external service           |
| `protected _stop(): Promise<void>`                              | Disconnect and drain in-flight messages   |
| `deliver(subject, envelope, context?): Promise<DeliveryResult>` | Deliver a message to the external channel |

### Example

```typescript
import { BaseRelayAdapter } from '@dorkos/relay';
import type { RelayPublisher, DeliveryResult, AdapterContext } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';

class SlackAdapter extends BaseRelayAdapter {
  private client: SlackClient | null = null;

  constructor(
    id: string,
    private readonly token: string
  ) {
    super(id, 'relay.human.slack', 'Slack');
  }

  protected async _start(relay: RelayPublisher): Promise<void> {
    this.client = new SlackClient(this.token);
    await this.client.connect();

    this.client.on('message', async (msg) => {
      this.trackInbound();
      await relay.publish(`relay.human.slack.${msg.userId}`, msg.payload, {
        from: `relay.human.slack.${this.id}`,
      });
    });
  }

  protected async _stop(): Promise<void> {
    await this.client?.disconnect();
    this.client = null;
  }

  async deliver(
    subject: string,
    envelope: RelayEnvelope,
    _context?: AdapterContext
  ): Promise<DeliveryResult> {
    if (!this.client) return { success: false, error: 'Not connected' };

    const userId = subject.slice('relay.human.slack.'.length);
    await this.client.send(userId, envelope.payload);
    this.trackOutbound();
    return { success: true };
  }
}
```

### Protected helpers

| Helper                    | Purpose                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trackOutbound()`         | Increment outbound message count. Call after successful delivery.                                                                                                       |
| `trackInbound()`          | Increment inbound message count. Call when receiving from external channel.                                                                                             |
| `recordError(err)`        | Set state to `'error'`, increment `errorCount`, set `lastError` and `lastErrorAt`. Does not catch/swallow -- the host handles isolation.                                |
| `this.relay`              | Reference to the `RelayPublisher`, set by `start()`, cleared by `stop()`.                                                                                               |
| `makeInboundCallbacks()`  | Returns an `AdapterInboundCallbacks` object with `trackInbound` and `recordError` bound to this adapter's state. Pass this to standalone inbound handler functions.     |
| `makeOutboundCallbacks()` | Returns an `AdapterOutboundCallbacks` object with `trackOutbound` and `recordError` bound to this adapter's state. Pass this to standalone outbound delivery functions. |

### Callback factories

When splitting inbound and outbound logic into standalone functions (recommended for testability), those functions need a way to update the adapter's status counters and error state. Rather than passing the entire adapter instance, `BaseRelayAdapter` provides two callback factory methods:

```typescript
// In your adapter's _start():
protected async _start(relay: RelayPublisher): Promise<void> {
  this.bot.on('message', (ctx) =>
    handleInboundMessage(ctx, relay, this.makeInboundCallbacks(), this.logger),
  );
}

// In your adapter's deliver():
const result = await deliverMessage(subject, envelope, {
  callbacks: this.makeOutboundCallbacks(),
  // ... other options
});
```

The returned callback objects contain only the methods that each direction needs -- `trackInbound` + `recordError` for inbound, `trackOutbound` + `recordError` for outbound. This keeps standalone handler functions decoupled from the adapter class while maintaining accurate status tracking.

### Shared utilities

Common envelope-parsing logic lives in `packages/relay/src/lib/payload-utils.ts` and is exported from the `@dorkos/relay` barrel. Adapters should import these shared helpers rather than duplicating the logic:

| Utility                                  | Purpose                                                                                                                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extractAgentIdFromEnvelope(envelope)`   | Extracts the agent ID from `envelope.metadata.agentId`. Returns `undefined` if absent.                                                                                                                                      |
| `extractSessionIdFromEnvelope(envelope)` | Extracts the session ID from `envelope.metadata.sessionId`. Returns `undefined` if absent.                                                                                                                                  |
| `extractApprovalData(payload)`           | Parses an `approval_required` StreamEvent payload. Returns `ApprovalData` or `null`.                                                                                                                                        |
| `escapeHtml(text)`                       | Escapes `&`, `<`, `>` for safe interpolation into Telegram HTML parse mode.                                                                                                                                                 |
| `splitMessage(text, maxLength)`          | Splits text at paragraph/sentence boundaries, keeping code fences balanced. Platform constants: `TELEGRAM_MAX_LENGTH` (4000), `SLACK_MAX_LENGTH` (3500).                                                                    |
| `splitTelegramHtml(markdown)`            | Splits raw Markdown first, then converts each chunk to Telegram HTML — every chunk stays within `TELEGRAM_HARD_LIMIT` (4096) with balanced tags. Use instead of `formatForPlatform` + `splitMessage` for Telegram delivery. |

```typescript
import {
  extractAgentIdFromEnvelope,
  extractSessionIdFromEnvelope,
} from '../../lib/payload-utils.js';

const agentId = extractAgentIdFromEnvelope(envelope) ?? 'unknown';
const sessionId = extractSessionIdFromEnvelope(envelope) ?? 'unknown';
```

### Design notes

- **Errors re-throw from `start()`.** The base class records the error in status, then re-throws so the host (`AdapterRegistry`) can handle isolation.
- **`deliver()` is not wrapped.** `AdapterRegistry` already wraps delivery with try/catch, timeout, and circuit breaker. Adding another layer would hide errors.
- **`_start()` / `_stop()` naming.** Prefixed with `_` to distinguish from the public lifecycle methods. Follows Node.js convention (`Writable._write()`, Winston `TransportStream._write()`).

## Compliance Test Suite

The compliance suite (`@dorkos/relay/testing`) validates that an adapter correctly implements the `RelayAdapter` contract. Run it against any adapter -- whether it extends `BaseRelayAdapter` or implements the interface directly.

### Usage

```typescript
import { runAdapterComplianceSuite } from '@dorkos/relay/testing';
import { SlackAdapter } from '../slack-adapter.js';

runAdapterComplianceSuite({
  name: 'SlackAdapter',
  createAdapter: () => new SlackAdapter('test-slack', 'xoxb-test-token'),
  deliverSubject: 'relay.human.slack.test',
});
```

### What it validates

The suite has two tiers. The **contract checks** run against every adapter. The
**capability-driven checks** are opt-in: an adapter declares a `capabilities`
object and the suite exercises only what is declared, against the adapter's real
code. This exists because the highest-severity adapter bugs the 2026-07 deep
review found (echo loops, split-after-format producing unbalanced markup,
approval cards hard-failing on unescaped tool input, duplicate inbound dispatch,
start/stop interleaving) all slipped through a suite that only checked shape and
lifecycle.

**Contract checks** (always run):

| Category             | Tests                                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Shape compliance** | `id` is a non-empty string, `subjectPrefix` is string or string[], `displayName` is a non-empty string, required methods exist         |
| **Status lifecycle** | Initial state is `'disconnected'`, `getStatus()` returns a valid `AdapterStatus` shape, `getStatus()` returns a copy (not a reference) |
| **testConnection**   | If present, returns `{ ok: boolean; error?: string }`                                                                                  |

**Lifecycle + delivery** — gated behind `capabilities.startable` (default
`true`). Network-backed adapters whose `start()` opens a real connection set
`startable: false` so the suite skips these rather than open a socket:

| Check                  | Pins                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| start/stop idempotency | `start()`/`stop()` called twice do not throw                                                     |
| double `start()`       | ends in a single connected adapter                                                               |
| stop-during-start      | `stop()` interleaved with an in-flight `start()` ends disconnected, reusable, no leaked handlers |
| `deliver()` returns    | a defined `DeliveryResult`                                                                       |
| StreamEvent rendering  | text_delta/done succeed, unrecognized types drop silently (gated behind `rendersStreamEvents`)   |

### The capability model

An adapter passes a `capabilities` object declaring what it supports. The suite
runs only the declared checks — **where an adapter cannot exercise a check
headlessly, it omits the capability; the suite never asserts a hollow pass.**

| Capability            | What it declares / provides                                                                 | Pins                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `startable`           | `boolean` (default `true`) — `start()`/`stop()` run without live credentials or a network   | which lifecycle/delivery checks run                                       |
| `rendersStreamEvents` | `boolean` (default `true`) — `deliver()` renders relay StreamEvents to a channel            | the StreamEvent-rendering checks (runtime fixtures set `false`)           |
| `echoPrevention`      | `{ selfFrom, externalFrom }` — a self-identity `from` and an external `from`                | `deliver()` drops self-originated messages, selectively (no loop)         |
| `messageSplitting`    | `{ limit, split, isValidChunk, toPlainText?, sampleMarkup? }` — the adapter's real splitter | over-limit content splits into within-limit, well-formed, lossless chunks |
| `approvalInputSafety` | `{ render, isValid, toPlainText? }` — the adapter's real card assembly                      | adversarial tool input renders valid platform markup and shows as typed   |
| `duplicateInbound`    | `{ deliverTwice(relay) }` — drives one event twice, returns the publish count               | a duplicated inbound event publishes exactly once                         |

```typescript
runAdapterComplianceSuite({
  name: 'TelegramAdapter',
  createAdapter: () => new TelegramAdapter('tg', { token, mode: 'polling' }),
  deliverSubject: 'relay.human.telegram.tg.424242',
  capabilities: {
    startable: false, // start() opens a live bot connection
    echoPrevention: { selfFrom: 'relay.human.telegram.tg.bot', externalFrom: 'agent:x' },
    messageSplitting: {
      limit: TELEGRAM_HARD_LIMIT,
      split: (t) => splitTelegramHtml(t),
      isValidChunk: isBalancedTelegramHtml,
      toPlainText: stripHtml,
    },
    approvalInputSafety: { render: renderApprovalCard, isValid: isBalancedTelegramHtml },
  },
});
```

The four built-in adapters wire it as: **telegram** (echo, splitting,
approval-input safety; `startable: false`), **slack** (echo, splitting;
`startable: false`), **webhook** (`startable: true`), **test-mode** (`startable: true`, `rendersStreamEvents:
false`). Checks a headless adapter can't run — e.g. Slack's live-connection
approval flow, or a 429 retry that requires a real platform client — are omitted
by that adapter rather than faked; the model is designed to light those up as
adapters gain injectable platform seams.

### Mock utilities

The `@dorkos/relay/testing` subpath also exports mock factories for adapter tests:

```typescript
import { createMockRelayPublisher, createMockRelayEnvelope } from '@dorkos/relay/testing';

const relay = createMockRelayPublisher(); // All methods are vi.fn() stubs
const envelope = createMockRelayEnvelope({ subject: 'relay.test.foo' });
```

## API Versioning

Adapters declare which relay API version they target via the `apiVersion` field in their `AdapterManifest`. The plugin loader checks this at load time and emits a warning-level log on mismatch. Version mismatches never block loading.

### Declaring a version

Import `RELAY_ADAPTER_API_VERSION` from `@dorkos/relay` and set it in your manifest:

```typescript
import { RELAY_ADAPTER_API_VERSION } from '@dorkos/relay';

export function getManifest(): AdapterManifest {
  return {
    type: 'my-adapter',
    displayName: 'My Adapter',
    description: 'A custom relay adapter.',
    category: 'custom',
    builtin: false,
    apiVersion: RELAY_ADAPTER_API_VERSION,
    configFields: [/* ... */],
    multiInstance: false,
  };
}
```

### Version check behavior

The plugin loader performs a simple `major.minor` comparison:

- **Major version mismatch** -- warning logged (e.g., adapter targets v1.x but host is v0.x)
- **Adapter minor > host minor** -- warning logged (adapter expects features the host doesn't have)
- **No `apiVersion` declared** -- no check performed, no warning

The comparison uses a manual `major.minor` split (no `semver` dependency).

### Versioning policy

- **Pre-1.0** (`0.x.y`): No stability guarantees. The `RelayAdapter` interface may change between minor versions.
- **Post-1.0**: Follow SemVer. Major bumps for breaking changes to required interface members, minor bumps for new optional members or behavioral changes.

## Adapter Template

A working starter template lives at `templates/relay-adapter/`. It provides a complete project structure with `BaseRelayAdapter`, the factory export, manifest with API versioning, and a pre-wired compliance test suite.

### Quick start

1. **Copy the template:**

   ```bash
   cp -r templates/relay-adapter my-org/dorkos-relay-my-adapter
   cd my-org/dorkos-relay-my-adapter
   ```

2. **Rename and customize:** Update the class name, `subjectPrefix`, manifest `type` / `displayName`, and `package.json` name.

3. **Implement three methods:** `_start()`, `_stop()`, and `deliver()` in your adapter class.

4. **Run the compliance suite:**

   ```bash
   pnpm test
   ```

5. **Configure in DorkOS:** Add an entry to `~/.dork/relay/adapters.json`:

   ```json
   {
     "adapters": [
       {
         "id": "my-adapter-1",
         "type": "plugin",
         "plugin": { "package": "dorkos-relay-my-adapter" },
         "config": { "apiKey": "your-api-key" }
       }
     ]
   }
   ```

### Template structure

```
templates/relay-adapter/
├── package.json              # ESM package with @dorkos/relay peer dep
├── tsconfig.json
├── README.md                 # Detailed setup instructions
└── src/
    ├── index.ts              # Factory default export + getManifest()
    ├── my-adapter.ts         # Working no-op adapter extending BaseRelayAdapter
    └── __tests__/
        └── my-adapter.test.ts  # Pre-wired compliance suite
```

Package naming convention: `dorkos-relay-{channel}` (e.g., `dorkos-relay-slack`, `dorkos-relay-discord`).

## Creating a Custom Adapter

For a real-world example, see the built-in Slack adapter at `packages/relay/src/adapters/slack/`. It demonstrates:

- Extending `BaseRelayAdapter` for boilerplate elimination
- Splitting inbound/outbound into separate modules for testability
- Streaming delivery with throttled updates
- Name caching to reduce external API calls
- `testConnection()` for lightweight credential validation

Here's a minimal custom adapter using `BaseRelayAdapter`:

```typescript
import { BaseRelayAdapter } from '@dorkos/relay';
import type { RelayPublisher, DeliveryResult, AdapterContext } from '@dorkos/relay';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';

export class DiscordAdapter extends BaseRelayAdapter {
  private client: DiscordClient | null = null;

  constructor(
    id: string,
    private readonly config: { token: string }
  ) {
    super(id, 'relay.human.discord', 'Discord');
  }

  protected async _start(relay: RelayPublisher): Promise<void> {
    this.client = new DiscordClient(this.config.token);
    await this.client.connect();

    this.client.on('message', async (msg) => {
      this.trackInbound();
      await relay.publish(
        `relay.human.discord.${msg.channelId}`,
        {
          content: msg.content,
          senderName: msg.author.username,
          channelType: msg.isDM ? 'dm' : 'group',
        },
        { from: `relay.human.discord.${this.id}` }
      );
    });
  }

  protected async _stop(): Promise<void> {
    await this.client?.disconnect();
    this.client = null;
  }

  async deliver(
    subject: string,
    envelope: RelayEnvelope,
    _context?: AdapterContext
  ): Promise<DeliveryResult> {
    if (!this.client) return { success: false, error: 'Not connected' };

    const channelId = subject.slice('relay.human.discord.'.length);
    const content =
      typeof envelope.payload === 'object' && 'content' in envelope.payload
        ? String(envelope.payload.content)
        : JSON.stringify(envelope.payload);

    await this.client.send(channelId, content);
    this.trackOutbound();
    return { success: true };
  }
}
```

**Key patterns:**

1. **Extend `BaseRelayAdapter`**: Pass `id`, `subjectPrefix`, and `displayName` to `super()`
2. **`_start()`**: Connect to external service — base class handles status transitions
3. **`_stop()`**: Clean up resources — base class handles idempotency
4. **`deliver()`**: Extract recipient from subject, send message, return `DeliveryResult`
5. **`trackInbound()` / `trackOutbound()`**: Call base class helpers to increment message counts
6. **Error handling**: Call `this.recordError(err)` to update status; never throw during `_stop()`

### Platform Formatting Instructions

When publishing inbound messages, adapters should include `formattingInstructions` in the `responseContext` to tell agents how to format their responses for the target platform. The Claude Code adapter passes these instructions through to the agent's system prompt without modification — it has no knowledge of specific platforms.

````typescript
responseContext: {
  platform: 'discord',
  maxLength: 2000,
  supportedFormats: ['text', 'markdown'],
  instructions: `Reply to subject ${subject} to respond.`,
  formattingInstructions: [
    'FORMATTING RULES (you MUST follow these):',
    '- Use Discord-flavored markdown: **bold**, *italic*, `code`, ```code blocks```.',
    '- Spoiler tags: ||text||. Block quotes: > text.',
    '- Do NOT use tables or headings — Discord ignores them.',
    '- Keep responses under 2000 characters.',
  ].join('\n'),
},
````

If `formattingInstructions` is omitted, the agent handler falls back to a generic hint when `supportedFormats` does not include `'markdown'`. For platforms that support standard Markdown, no fallback is applied.

## Instance-Scoped State

Adapters with `multiInstance: true` (where multiple instances of the same type can coexist) **must not** use module-level mutable state such as `Map`s, `Set`s, or plain objects at the top of a file. Module-level state is shared across all instances of the adapter, leading to cross-contamination when multiple instances run simultaneously.

Instead, define a typed state container and create one per adapter instance:

```typescript
// outbound.ts
export interface MyAdapterOutboundState {
  activeStreams: Map<string, ActiveStream>;
  approvalTimeouts: Map<string, ReturnType<typeof setTimeout>>;
}

export function createMyAdapterOutboundState(): MyAdapterOutboundState {
  return {
    activeStreams: new Map(),
    approvalTimeouts: new Map(),
  };
}
```

The adapter class owns the state instance and passes it to standalone functions via an options object:

```typescript
// my-adapter.ts
class MyAdapter extends BaseRelayAdapter {
  private readonly outboundState = createMyAdapterOutboundState();

  async deliver(subject: string, envelope: RelayEnvelope): Promise<DeliveryResult> {
    return deliverMessage(subject, envelope, {
      state: this.outboundState,
      callbacks: this.makeOutboundCallbacks(),
    });
  }
}
```

The built-in adapters demonstrate this pattern: `TelegramOutboundState` in `packages/relay/src/adapters/telegram/outbound.ts` and `SlackOutboundState` in `packages/relay/src/adapters/slack/approval.ts`.

## Streaming API Wrappers

When an external platform provides unofficial or untyped streaming APIs, isolate the type-unsafe code in a dedicated `stream-api.ts` file. This keeps `as unknown` casts and type assertions out of the main adapter logic, making it clear where the type boundary lies and limiting the blast radius of API changes.

```
adapters/slack/
├── stream-api.ts       # Wraps Slack's streaming chat.update with typed interface
├── stream.ts           # Streaming logic using the typed wrapper
├── outbound.ts         # Delivery router (delegates to stream.ts or buffered path)
└── ...
```

The wrapper exports a typed function that internally handles the cast:

```typescript
// stream-api.ts
import type { WebClient } from '@slack/web-api';

export async function streamingChatUpdate(
  client: WebClient,
  channel: string,
  ts: string,
  text: string
): Promise<void> {
  // Slack's chat.update typing doesn't expose streaming params
  await (client as unknown as StreamCapableClient).chat.update({
    channel,
    ts,
    text,
  });
}
```

Both `packages/relay/src/adapters/telegram/stream-api.ts` and `packages/relay/src/adapters/slack/stream-api.ts` follow this pattern.

## File Organization for Large Adapters

As adapters grow to support streaming, tool approvals, and other features, a single file becomes unwieldy. Split by concern:

| File                   | Responsibility                                                          |
| ---------------------- | ----------------------------------------------------------------------- |
| `{adapter}-adapter.ts` | Main adapter class, lifecycle (`_start` / `_stop`), wiring              |
| `inbound.ts`           | Inbound message handling and normalization                              |
| `outbound.ts`          | Outbound delivery router, delegates to `stream.ts` or buffered delivery |
| `stream.ts`            | Streaming response handling (throttled updates, final flush)            |
| `stream-api.ts`        | Typed wrappers for untyped streaming APIs (isolates `as unknown` casts) |
| `approval.ts`          | Tool approval state, timeout management, platform-native approval UI    |
| `index.ts`             | Barrel export                                                           |

The Slack adapter demonstrates the full split:

```
packages/relay/src/adapters/slack/
├── index.ts              # Barrel
├── slack-adapter.ts      # Main class, lifecycle, auth failure handling
├── inbound.ts            # Socket Mode message handling, respond mode gating, DM policy, event dedup
├── outbound.ts           # Delivery router, message splitting
├── stream.ts             # Streaming chat.update logic
├── stream-api.ts         # Typed wrapper for Slack streaming API
├── approval.ts           # Approval state, Block Kit buttons, timeouts
├── thread-tracker.ts     # LRU thread participation tracker for thread-aware mode
├── presence.ts           # Working-presence indicator, driven by the turn
├── private-notification.ts # Single private send for deliverPrivateNotification (no retries)
├── proxy.ts              # Corporate-proxy support for the adapter's network traffic
├── slack-manifest.ts     # SLACK_MANIFEST and configuration constants
└── slack-platform-client.ts # PlatformClient implementation
```

Each file receives its dependencies (state, callbacks, client) via function parameters rather than importing module-level singletons. This makes every function independently testable.

## PlatformClient Architecture

The `PlatformClient` interface separates platform-specific communication from relay orchestration:

- **RelayAdapter** owns: lifecycle management, subject matching, envelope handling, status tracking, compliance
- **PlatformClient** owns: posting messages, editing messages, streaming, typing indicators, action prompts

The adapter creates and destroys its platform client during `_start()` / `_stop()`:

```typescript
// In TelegramAdapter._start():
this.platformClient = new GrammyPlatformClient(bot, this.logger);

// In SlackAdapter._start():
this.platformClient = new SlackPlatformClient(app.client, { nativeStreaming }, this.logger);
```

PlatformClient never sees `RelayEnvelope` or relay subjects — it operates on thread IDs and content strings only.

### PlatformClient Interface

```typescript
interface PlatformClient {
  readonly platform: string;
  postMessage(threadId: string, content: string, format?: string): Promise<{ messageId: string }>;
  editMessage(threadId: string, messageId: string, content: string): Promise<void>;
  deleteMessage(threadId: string, messageId: string): Promise<void>;
  stream(threadId: string, content: AsyncIterable<string>): Promise<{ messageId: string }>;
  postAction(
    threadId: string,
    prompt: string,
    actions: Array<{ label: string; value: string }>
  ): Promise<{ messageId: string }>;
  handleInbound(relay: RelayPublisher): void;
  destroy(): Promise<void>;
}
```

### Built-in Platform Clients

| Client                 | Platform | Key Features                                                                      |
| ---------------------- | -------- | --------------------------------------------------------------------------------- |
| `GrammyPlatformClient` | Telegram | post/edit/delete, inline keyboards (typing lives with the turn, in `outbound.ts`) |
| `SlackPlatformClient`  | Slack    | post/edit/delete (the working indicator lives with the turn, in `presence.ts`)    |

Streaming delivery lives inside each adapter's own outbound path — the
Telegram adapter throttles `sendMessageDraft` edits (200ms) and Slack posts
then edits a single message — driven directly from the adapter's `deliver()`
implementation as `text_delta` / `done` / `error` StreamEvents arrive.

## ThreadIdCodec

The `ThreadIdCodec` interface standardizes how adapters encode and decode relay subjects:

```typescript
interface ThreadIdCodec {
  readonly prefix: string;
  encode(platformId: string, channelType: 'dm' | 'group'): string;
  decode(subject: string): { platformId: string; channelType: 'dm' | 'group' } | null;
}
```

### Convention

- DM subjects: `{prefix}.{platformId}` (e.g., `relay.human.telegram.12345`)
- Group subjects: `{prefix}.group.{platformId}` (e.g., `relay.human.slack.group.C123`)
- The prefix check uses `${prefix}.` to prevent false matches between similar prefixes (e.g., a base `telegram` prefix vs an instance-scoped `telegram.<instanceId>`)

### Built-in codecs

| Codec                   | Prefix                 | Platform ID               |
| ----------------------- | ---------------------- | ------------------------- |
| `TelegramThreadIdCodec` | `relay.human.telegram` | Numeric chat ID           |
| `SlackThreadIdCodec`    | `relay.human.slack`    | Channel ID (C/D/G prefix) |

### Usage in adapters

Adapters should delegate `buildSubject()` and `extractId()` functions to their codec:

```typescript
const codec = new TelegramThreadIdCodec();

export function buildSubject(chatId: number, isGroup: boolean): string {
  return codec.encode(String(chatId), isGroup ? 'group' : 'dm');
}

export function extractChatId(subject: string): number | null {
  const decoded = codec.decode(subject);
  if (!decoded) return null;
  const id = Number(decoded.platformId);
  return Number.isInteger(id) ? id : null;
}
```

## Tool Approval Events

When an agent encounters a tool call requiring human approval (e.g., writing a file or running a command), the relay publishes an `approval_required` event. Chat adapters render platform-native approval UI -- Slack Block Kit buttons, Telegram inline keyboards -- and route user decisions back through the relay bus to the Claude Code adapter.

### Event Flow

1. The agent runtime emits an `approval_required` StreamEvent on the adapter's outbound subject (e.g., `relay.human.telegram.{chatId}`)
2. The adapter's outbound module detects the event via `extractApprovalData()` from `payload-utils.ts`
3. The adapter renders a platform-native approval prompt with Approve/Deny controls
4. The user clicks Approve or Deny
5. The adapter publishes an `approval_response` payload to `relay.system.approval.{agentId}`
6. The CCA adapter's `approval-handler.ts` receives the response and calls `agentManager.approveTool(sessionId, toolCallId, approved)`

### Key Utilities

Shared helpers in `packages/relay/src/lib/` handle the parsing and the words of the card:

```typescript
import { extractApprovalData, escapeHtml, type ApprovalData } from '../../lib/payload-utils.js';
import { buildApprovalCard } from '../../lib/approval-card.js';
```

| Utility                         | Purpose                                                                                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extractApprovalData(payload)`  | Parses an `approval_required` StreamEvent payload and returns `ApprovalData` (with `toolCallId`, `toolName`, `input`, `timeoutMs`, and optional `inputComplete`, `description` and `decisionReason`) or `null` if the payload is not an approval event. |
| `buildApprovalCard(data, fits)` | Returns the words of the card: the whole request and its labelled notes, or one line and no Approve when the request is missing or `fits` says it is too long. Unescaped: the adapter escapes.                                                          |
| `escapeHtml(text)`              | Escapes text for Telegram's HTML parse mode. Unescaped tool input makes Telegram reject the card with a 400, and the tool call hangs until timeout.                                                                                                     |
| `clearApprovalTimeout(id)`      | Cancels a pending auto-deny timeout when the user responds before it fires. Each adapter's outbound module exports this.                                                                                                                                |

### Approval Response Payload

When the user clicks Approve or Deny, the adapter publishes this payload to `relay.system.approval.{agentId}`:

```typescript
{
  type: 'approval_response',
  toolCallId: string,    // From the original approval_required event
  sessionId: string,     // The CCA session key
  approved: boolean,     // true = Approve, false = Deny
  respondedBy?: string,  // Platform user ID (e.g., Slack user ID)
  platform?: string,     // 'slack', 'telegram', etc.
}
```

Publish it as the adapter's own approval principal, `approvalBridgePrincipal(platform, this.id)` from `packages/relay/src/lib/approval-principal.ts` (`relay.system.approval-bridge.{platform}.{adapterId}`). The Claude Code adapter refuses an approval from any other sender, and one whose `platform` differs from the principal's, before the server-side authorizer runs (DOR-2431). Nothing in the payload proves who clicked, because the agent waiting on the card knows its own session id and tool call id; the `from` is the one field it cannot choose.

### Platform Implementations

**What a card shows.** The whole request, one argument to a line, from `@dorkos/shared/approval-request`. Line breaks inside a value are written `\n`, and hidden characters and long blank runs are written in words. Notes go below the request, each with a label. A card offers Approve only when all of that fits, measured on the final escaped text:

| Platform | Block                                                         | Limit                                                                     |
| -------- | ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Slack    | `plain_text` sections, `emoji: false`, `expand: true`         | 3,000 characters in each section, 4,000 on the card, after `&<>` escaping |
| Telegram | `<pre>` for the request, `<code>` for the tool name and notes | 4,096 characters of finished HTML, tags and entities included             |

Otherwise the card has only Deny. The adapter remembers which cards those are, and ignores an approve press for one.

**Slack** registers Bolt action handlers for `tool_approve` and `tool_deny` action IDs. Button clicks are acknowledged via `ack()`, the approval response is published, and the original message is updated to show the decision result with `chat.update`.

**Telegram** registers a `callback_query:data` handler on the grammy bot. Inline keyboard button presses carry a compact JSON payload with a callback key that maps to the stored approval metadata via `callbackIdMap`. After publishing the response, the message is edited to show the result.

### Who Can Respond

Approval buttons carry **no authorizer check** — this is a deliberate, documented product stance, not an oversight. In a group chat or channel, any member of the bound chat can approve or deny a tool execution; the `respondedBy` field records who did, but nothing gates the click. Users who need approvals restricted to themselves should bind agents with approval-gated permissions to private chats or DMs rather than shared channels. This caveat must stay visible in user-facing approval documentation (see `docs/guides/tool-approval.mdx`, "Approvals in Chat").

### Implementing in a New Adapter

To support tool approvals in a custom adapter:

1. **Detect the event**: In your outbound delivery logic, use `extractApprovalData(envelope.payload)` to check if a message is an approval request. If it returns non-null, render approval UI instead of a plain text message.

2. **Render approval controls**: Get the words from `buildApprovalCard`, escape them, and add platform-native controls: Approve and Deny when `canApprove` is true, only Deny otherwise. Check an approve press against the card you sent, not against what the press carries. Store the `toolCallId`, `sessionId`, and `agentId` so you can reference them when the user responds.

3. **Set a timeout**: Start a timer using `timeoutMs` from the `ApprovalData`. If the user does not respond before the timeout, the agent runtime auto-denies. You may want to update the UI to reflect expiry.

4. **Handle the user response**: When the user clicks Approve or Deny, publish an `approval_response` payload (see schema above) to `relay.system.approval.{agentId}`, from your adapter's approval principal, and cancel the timeout. Update the approval UI to reflect the decision.

5. **Clean up**: Remove any stored state for the approval (callback mappings, timers) after the response is published.

## Adapter Documentation

Each built-in adapter can ship a `docs/setup.md` file containing a full setup guide rendered in the client's side-panel Sheet. Plugin adapters can provide equivalent content inline via their `getManifest()` return value.

### File Convention

Place a `setup.md` file under `src/adapters/<type>/docs/`:

```
packages/relay/src/adapters/
├── telegram/
│   ├── docs/
│   │   └── setup.md        # Full markdown setup guide
│   └── telegram-adapter.ts
├── slack/
│   ├── docs/
│   │   └── setup.md
│   └── slack-adapter.ts
└── webhook/
    ├── docs/
    │   └── setup.md
    └── webhook-adapter.ts
```

The guide is standard Markdown. It typically covers prerequisites, step-by-step configuration instructions, and troubleshooting tips.

### Build Step

The `packages/relay` build script copies `.md` files from source adapter docs directories into `dist/`:

```json
{
  "build": "tsc && for d in src/adapters/*/docs; do [ -d \"$d\" ] && mkdir -p \"${d/src/dist}\" && cp \"$d\"/*.md \"${d/src/dist}/\"; done"
}
```

After building, the compiled package contains `dist/adapters/<type>/docs/setup.md` alongside the compiled adapter code.

### Server-Side Loading

On startup, `AdapterManager.initialize()` calls `enrichManifestsWithDocs()` after populating built-in manifests. This method:

1. Iterates over all registered manifests
2. Skips any manifest that already has a `setupGuide` value (e.g., plugin adapters with inline guides)
3. Resolves the adapter's `docs/setup.md` path using `createRequire` to locate the `@dorkos/relay` package dist directory
4. Reads the file and sets its contents as the `setupGuide` field on the manifest
5. Silently skips adapters without a docs file (no error)

### Plugin Adapters

Plugin adapters can provide a `setupGuide` string directly in their `getManifest()` return value:

```typescript
export function getManifest(): AdapterManifest {
  return {
    type: 'my-adapter',
    displayName: 'My Adapter',
    // ... other fields
    setupGuide: '# Setup\n\nFollow these steps to configure My Adapter...',
  };
}
```

When `setupGuide` is already present, `enrichManifestsWithDocs()` does not attempt to load a file.

### `helpMarkdown` on Config Fields

Individual config fields can include a `helpMarkdown` property containing Markdown content displayed in a collapsible disclosure below the field input. Use this for field-specific instructions that would be too verbose for the `description` property:

```typescript
{
  key: 'token',
  label: 'Bot Token',
  type: 'password',
  required: true,
  description: 'Token from @BotFather on Telegram.',
  helpMarkdown: '1. Open Telegram and search for **@BotFather**\n2. Send `/newbot`\n3. Copy the token provided',
}
```

## Related

- `packages/relay/src/types.ts` — RelayAdapter interface and config types
- `packages/relay/src/base-adapter.ts` — Optional BaseRelayAdapter abstract class
- `packages/relay/src/version.ts` — RELAY_ADAPTER_API_VERSION constant
- `packages/relay/src/adapter-plugin-loader.ts` — Dynamic plugin loading from npm and local paths
- `packages/relay/src/testing/` — Compliance test suite and mock utilities
- `packages/relay/src/adapter-registry.ts` — AdapterRegistry lifecycle management
- `apps/server/src/services/relay/adapter-manager.ts` — Server-side hot-reload, catalog, and updateConfig
- `apps/server/src/services/relay/adapter-factory.ts` — Adapter instantiation per config type
- `apps/server/src/services/relay/binding-store.ts` — Binding persistence and resolution scoring
- `apps/server/src/services/relay/binding-router.ts` — Runtime routing from relay.human.> to relay.agent.\*
- `packages/shared/src/relay-adapter-schemas.ts` — AdapterManifest, ConfigField, CatalogEntry, AdapterBinding and the other adapter Zod schemas (re-exported from `relay-schemas.ts`)
- `packages/relay/src/adapter-delivery.ts` — Adapter delivery: detached agent subjects, awaited timeout for the rest, SQLite indexing
- `apps/server/src/services/relay/adapter-config.ts` — Secret masking and password preservation
- `packages/shared/src/transport.ts` — Transport interface including updateConfig()
- `templates/relay-adapter/` — Starter template for new adapters
- `decisions/0030-dynamic-import-for-adapter-plugins.md` — ADR for plugin loading and factory export pattern
