# Webhook Adapter Setup

Send DorkOS messages to any web address as signed HTTP requests.

## Overview

A webhook sends messages out. Each message routed to the webhook's address is sent as a `POST` to the URL you set, signed with HMAC-SHA256 so the receiving service can check it came from your DorkOS.

A webhook does not take incoming posts. To let an outside service reach DorkOS, connect it under Connections and use its events.

The signature follows the Stripe-style format: the HMAC is computed over `{timestamp}.{body}`, which ties each request to the moment it was sent.

## Address

Each webhook has its own address under `relay.webhook.`, such as `relay.webhook.my-service`. Messages sent to that address go out through this webhook. Use a name that says where they go.

## Outbound Webhooks

### URL Requirements

The outbound URL must:

- Accept **POST** requests with a `Content-Type: application/json` body
- Return a **2xx** status code to indicate success
- The response body is ignored by DorkOS

DorkOS never follows a redirect: a `3xx` answer counts as a failed send.

### Signed Requests

Every request carries three headers:

| Header        | Description                                                 |
| ------------- | ----------------------------------------------------------- |
| `X-Signature` | HMAC-SHA256 hex digest of `{timestamp}.{body}`              |
| `X-Timestamp` | Unix epoch timestamp (seconds) when the request was created |
| `X-Nonce`     | A unique identifier for this request                        |

The signature is computed as:

```
HMAC-SHA256(secret, "{X-Timestamp}.{body}")
```

Your service checks it with the same outbound secret.

### Custom Headers

Provide a JSON object of additional HTTP headers sent with every outbound request. This is useful for authentication tokens or routing metadata:

```json
{
  "Authorization": "Bearer your-api-key",
  "X-Custom-Header": "value"
}
```

Leave this field empty if no custom headers are needed.

Treat this field as a secret. DorkOS stores these values encrypted, hides them when it reads the settings back, and never writes them to a log — an API key belongs here, not in a plain settings file.

### Loop Protection

Every outbound request also carries the budget the message is travelling on:

| Header                | Description                                           |
| --------------------- | ----------------------------------------------------- |
| `X-Relay-Hop-Count`   | How many relay hops this message has already taken    |
| `X-Relay-Max-Hops`    | The ceiling after which DorkOS stops passing it along |
| `X-Relay-Call-Budget` | How many more turns the message may start             |
| `X-Relay-Expires-At`  | When the chain ends, in epoch milliseconds            |

A service that passes the message on can carry these along, so the chain stops where it should.

## Secret Generation

The outbound secret signs every request. Generate a secure random secret (minimum 16 characters):

```bash
openssl rand -hex 32
```

This produces a 64-character hex string suitable for HMAC-SHA256 signing.

## Checking a Signature

On the receiving side, recompute the signature and compare it:

```bash
# The values from the request
SECRET="your-outbound-secret"
TIMESTAMP="the X-Timestamp header"
BODY='the raw request body'

echo -n "${TIMESTAMP}.${BODY}" | openssl dgst -sha256 -hmac "${SECRET}" | cut -d' ' -f2
```

The output must match the `X-Signature` header. Use a constant-time comparison in your code.
