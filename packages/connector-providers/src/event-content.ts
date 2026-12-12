/** Provider-neutral event normalization and authenticated at-rest payload protection. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  ConnectorEventContentSchema,
  CONNECTOR_EVENT_CONTROL,
  CONNECTOR_EVENT_INVISIBLE,
  CONNECTOR_EVENT_MAX_FIELD_CHARS,
  CONNECTOR_EVENT_MAX_FIELDS,
  CONNECTOR_EVENT_MAX_KEY_CHARS,
  CONNECTOR_EVENT_MAX_PAYLOAD_BYTES,
  type ConnectorEventContent,
  type ConnectorEventContentVersion,
  type ConnectorEventDefinition,
} from './connector-event-schemas.js';

/** How deep the flatten walks: a path has at most this many keys. */
const MAX_FIELD_DEPTH = 4;
/** How many items of each array the flatten keeps. */
const MAX_ARRAY_ITEMS = 10;
/** Each control becomes a space, so a value cannot add a line. */
const CONTROL = new RegExp(CONNECTOR_EVENT_CONTROL.source, 'g');
/** Each invisible character goes. */
const INVISIBLE = new RegExp(CONNECTOR_EVENT_INVISIBLE.source, 'gu');
/** A high surrogate left at the end of a cut. */
const TRAILING_HIGH_SURROGATE = /[\uD800-\uDBFF]$/;
/** A key that would set an object's prototype instead of a field. */
const PROTO_KEY = '__proto__';
/**
 * Words that mark a key as holding a secret. A key containing one, after
 * lowercasing and dropping everything but letters and digits, is dropped with
 * everything under it: a payload secret is never stored, even encrypted. A
 * false drop is fine; a kept secret is not.
 */
const SECRET_KEY_WORDS = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'authorization',
  'oauth',
  'cookie',
  'session',
  'signature',
  'privatekey',
  'credential',
  'bearer',
];
/**
 * Words that mark a secret only as a whole word of the key, since inside
 * another word they mean something else: `auth` drops `X-Auth` and
 * `authHeader`, never `author` or `author_association`.
 */
const SECRET_WHOLE_WORDS = ['auth'];

/** Whether `key` looks like it names a secret (`access_token`, `X-Api-Key`, `refreshToken`). */
function isSecretKey(key: string): boolean {
  const folded = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SECRET_KEY_WORDS.some((word) => folded.includes(word))) return true;
  // Words split at separators and at a lower-to-upper case change.
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.some((word) => SECRET_WHOLE_WORDS.includes(word));
}

type FieldValue = string | number | boolean;

/**
 * Outside text as plain text: controls become spaces, invisible characters go,
 * then a cap in UTF-16 units (what the schema counts), never splitting a pair.
 */
function plain(value: string, maxUnits: number): string {
  // A first cut bounds the work on a huge string.
  const cleaned = value
    .slice(0, maxUnits * 2 + 64)
    .replace(CONTROL, ' ')
    .replace(INVISIBLE, '')
    .slice(0, maxUnits);
  return TRAILING_HIGH_SURROGATE.test(cleaned) ? cleaned.slice(0, -1) : cleaned;
}

/** Every string, number or boolean leaf of `payload` under its dotted path, sorted by path. */
function flattenLeaves(payload: Record<string, unknown>): Array<[string, FieldValue]> {
  const leaves = new Map<string, FieldValue>();
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node === 'string') {
      if (path.length) leaves.set(path.join('.'), plain(node, CONNECTOR_EVENT_MAX_FIELD_CHARS));
      return;
    }
    if (typeof node === 'boolean' || (typeof node === 'number' && Number.isFinite(node))) {
      if (path.length) leaves.set(path.join('.'), node);
      return;
    }
    if (node === null || typeof node !== 'object' || path.length >= MAX_FIELD_DEPTH) return;
    const entries: Array<[string, unknown]> = Array.isArray(node)
      ? node.slice(0, MAX_ARRAY_ITEMS).map((item, index) => [String(index), item])
      : Object.entries(node);
    for (const [rawKey, child] of entries) {
      const key = plain(rawKey, CONNECTOR_EVENT_MAX_KEY_CHARS).trim();
      // A key that cleans to the same path as an earlier one keeps the earlier leaf.
      if (key && key !== PROTO_KEY && !isSecretKey(key) && !leaves.has([...path, key].join('.')))
        walk(child, [...path, key]);
    }
  };
  walk(payload, []);
  return [...leaves].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** UTF-8 size of `value` as JSON. */
function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * Normalize an outside payload into version 2 content: the title, the six
 * allowlisted text fields as before, and every leaf under its dotted path.
 * Only bounded leaves are kept, never an object. Leaves past the count cap,
 * or that would take the content over {@link CONNECTOR_EVENT_MAX_PAYLOAD_BYTES},
 * are dropped from the end, and `fieldsCut` says so.
 */
export function normalizeConnectorEventContent(
  definition: ConnectorEventDefinition,
  payload: Record<string, unknown>
): ConnectorEventContent {
  const text = ['subject', 'title', 'text', 'body', 'message', 'url']
    .flatMap((key) =>
      typeof payload[key] === 'string' ? [`${key}: ${payload[key].slice(0, 8_000)}`] : []
    )
    .join('\n')
    .slice(0, 48_000);
  const base = { version: 2 as const, title: definition.displayName, text };
  const leaves = flattenLeaves(payload);
  const fields: Record<string, FieldValue> = {};
  // Counted with `fieldsCut` present, so the total stays under the cap either way.
  let bytes = jsonBytes({ ...base, fields: {}, fieldsCut: true });
  let kept = 0;
  for (const [path, value] of leaves) {
    if (kept === CONNECTOR_EVENT_MAX_FIELDS) break;
    const add = jsonBytes(path) + 1 + jsonBytes(value) + (kept ? 1 : 0);
    if (bytes + add > CONNECTOR_EVENT_MAX_PAYLOAD_BYTES) break;
    fields[path] = value;
    bytes += add;
    kept += 1;
  }
  return ConnectorEventContentSchema.parse({
    ...base,
    fields,
    ...(kept < leaves.length ? { fieldsCut: true } : {}),
  });
}

/**
 * The content to hand an install that reads `versions`. Content in a version
 * it does not read is served as version 1, its title and text, without fields.
 *
 * @param versions - The versions the install said it reads; absent means version 1 only.
 */
export function connectorEventContentFor(
  content: ConnectorEventContent,
  versions: readonly ConnectorEventContentVersion[] = [1]
): ConnectorEventContent {
  if (versions.includes(content.version)) return content;
  return { version: 1, title: content.title, text: content.text };
}

/**
 * The body an agent reads: the text, then for version 2 a `Fields:` block of
 * `path: value` lines. The caller puts it inside content already marked as
 * outside words.
 */
export function connectorEventBody(content: ConnectorEventContent): string {
  if (content.version === 1) return content.text;
  const lines = Object.entries(content.fields).map(([path, value]) => `${path}: ${value}`);
  if (!lines.length) return content.text;
  if (content.fieldsCut) lines.push('(more fields were left out)');
  return `${content.text}\n\nFields:\n${lines.join('\n')}`;
}

/** Scope authenticated with ciphertext to prevent cross-inbox substitution. */
export interface ConnectorEventPayloadScope {
  /** Required by shared hosted custody; local per-instance custody leaves this absent. */
  tenantId?: string;
  providerInstanceId: string;
  subscriptionId: string;
  providerEventId: string;
  expiresAt: string;
}

/** Independently managed AES-256-GCM keys; active key ID supports non-destructive rotation. */
export interface ConnectorEventPayloadKeys {
  activeKeyId: string;
  keys: ReadonlyMap<string, Uint8Array>;
}

/** Encrypt event content under a separate event key, bound to exact routing and original expiry. */
export class ConnectorEventPayloadProtector {
  constructor(private readonly config: ConnectorEventPayloadKeys) {
    if (
      !/^[A-Za-z0-9_-]{1,64}$/.test(config.activeKeyId) ||
      !config.keys.has(config.activeKeyId) ||
      [...config.keys.values()].some((key) => key.byteLength !== 32)
    ) {
      throw new Error('Event content protection is not configured.');
    }
  }

  /** Produce a versioned, scope-authenticated envelope without exposing key material. */
  protect(content: ConnectorEventContent, scope: ConnectorEventPayloadScope): string {
    const body = JSON.stringify(ConnectorEventContentSchema.parse(content));
    if (Buffer.byteLength(body) > CONNECTOR_EVENT_MAX_PAYLOAD_BYTES)
      throw new Error('Event content is too large.');
    const nonce = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.config.keys.get(this.config.activeKeyId)!,
      nonce
    );
    cipher.setAAD(Buffer.from(this.aad(scope)));
    const data = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
    return [
      'v1',
      this.config.activeKeyId,
      nonce.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      data.toString('base64url'),
    ].join('.');
  }

  /** Resolve only unexpired content for its exact destination identity, with payload-free failures. */
  reveal(envelope: string, scope: ConnectorEventPayloadScope, now: number): ConnectorEventContent {
    try {
      if (
        !Number.isFinite(now) ||
        !Number.isFinite(Date.parse(scope.expiresAt)) ||
        Date.parse(scope.expiresAt) <= now ||
        envelope.length > 100_000
      )
        throw new Error();
      const parts = envelope.split('.');
      if (parts.length !== 5 || parts[0] !== 'v1') throw new Error();
      const [, keyId, nonce, tag, encrypted] = parts;
      const key = this.config.keys.get(keyId);
      if (
        !key ||
        !/^[A-Za-z0-9_-]+$/.test(nonce) ||
        !/^[A-Za-z0-9_-]+$/.test(tag) ||
        !/^[A-Za-z0-9_-]+$/.test(encrypted)
      )
        throw new Error();
      const iv = Buffer.from(nonce, 'base64url');
      const authTag = Buffer.from(tag, 'base64url');
      if (iv.length !== 12 || authTag.length !== 16) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(this.aad(scope)));
      decipher.setAuthTag(authTag);
      const body = Buffer.concat([
        decipher.update(Buffer.from(encrypted, 'base64url')),
        decipher.final(),
      ]);
      if (body.length > CONNECTOR_EVENT_MAX_PAYLOAD_BYTES) throw new Error();
      return ConnectorEventContentSchema.parse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
      );
    } catch {
      // Decryption/JSON/Zod errors can contain private content; this boundary must discard their causes.
      // eslint-disable-next-line preserve-caught-error -- prevent private payloads escaping through error causes
      throw new Error('Event content is unavailable.');
    }
  }

  private aad(scope: ConnectorEventPayloadScope): string {
    return JSON.stringify([
      'connector-event-v1',
      scope.tenantId ?? '',
      scope.providerInstanceId,
      scope.subscriptionId,
      scope.providerEventId,
      scope.expiresAt,
    ]);
  }
}
