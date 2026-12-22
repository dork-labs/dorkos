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
import {
  isSafeKeyPath,
  isSecretKey,
  isSecretPair,
  redactSecrets,
} from './event-content-secrets.js';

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
/** The top-level string keys the text line holds, so the fields leave them out. */
const TEXT_KEYS = ['subject', 'title', 'text', 'body', 'message', 'url'];
/** How much of each text key the text line keeps. */
const MAX_TEXT_KEY_CHARS = 8_000;

type FieldValue = string | number | boolean;

/** `value` cut to `maxUnits` UTF-16 units (what the schema counts), never splitting a pair. */
function cut(value: string, maxUnits: number): string {
  const kept = value.slice(0, maxUnits);
  return TRAILING_HIGH_SURROGATE.test(kept) ? kept.slice(0, -1) : kept;
}

/** Outside text as plain text: controls become spaces, invisible characters go. */
function clean(value: string, maxUnits: number): string {
  // A first cut bounds the work on a huge string.
  return value
    .slice(0, maxUnits * 2 + 64)
    .replace(CONTROL, ' ')
    .replace(INVISIBLE, '');
}

/** A key as plain text, capped. */
function plainKey(value: string): string {
  return cut(clean(value, CONNECTOR_EVENT_MAX_KEY_CHARS), CONNECTOR_EVENT_MAX_KEY_CHARS);
}

/**
 * A string leaf as plain text with every credential-shaped part redacted,
 * capped. Redacted before the cap, so a cut never leaves half a token to miss.
 */
function plainValue(value: string): string {
  const max = CONNECTOR_EVENT_MAX_FIELD_CHARS;
  return cut(redactSecrets(clean(value, max)), max);
}

/**
 * Whether a key names a secret, read whole before any cap, so a long key
 * cannot push the secret word past the cut.
 */
function isSecretRawKey(rawKey: string): boolean {
  return isSecretKey(rawKey.replace(CONTROL, ' ').replace(INVISIBLE, ''));
}

/**
 * The first items of `list` under their indexes, less each item that follows
 * a string naming a secret: a flat header list (`['X-Api-Key', value, …]`).
 */
function arrayEntries(list: unknown[]): Array<[string, unknown]> {
  return list.slice(0, MAX_ARRAY_ITEMS).flatMap((item, index): Array<[string, unknown]> => {
    const before = list[index - 1];
    return typeof before === 'string' && isSecretKey(before) ? [] : [[String(index), item]];
  });
}

/** Every string, number or boolean leaf of `payload` under its dotted path, sorted by path. */
function flattenLeaves(payload: Record<string, unknown>): Array<[string, FieldValue]> {
  const leaves = new Map<string, FieldValue>();
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node === 'string') {
      if (path.length) leaves.set(path.join('.'), plainValue(node));
      return;
    }
    if (typeof node === 'boolean' || (typeof node === 'number' && Number.isFinite(node))) {
      if (path.length) leaves.set(path.join('.'), node);
      return;
    }
    if (node === null || typeof node !== 'object' || path.length >= MAX_FIELD_DEPTH) return;
    if (isSecretPair(node)) return;
    const entries = Array.isArray(node) ? arrayEntries(node) : Object.entries(node);
    for (const [rawKey, child] of entries) {
      const key = plainKey(rawKey).trim();
      const childPath = [...path, key];
      // A key that cleans to the same path as an earlier one keeps the earlier leaf.
      if (
        key &&
        key !== PROTO_KEY &&
        // The exemption holds only for a raw key that is exactly its plain
        // form, so no cut, trim or hidden character can turn into a safe path,
        // and only when no key on the path holds a dot, so one key named
        // `issue.key` is not the path `issue` › `key`.
        (!isSecretRawKey(rawKey) ||
          (rawKey === key &&
            childPath.every((segment) => !segment.includes('.')) &&
            isSafeKeyPath(childPath.join('.'), child))) &&
        !leaves.has(childPath.join('.'))
      )
        walk(child, childPath);
    }
  };
  // The text line already holds the top-level text keys; storing them twice adds nothing.
  const top = Object.entries(payload).filter(
    ([key, value]) => !(TEXT_KEYS.includes(key) && typeof value === 'string')
  );
  walk(Object.fromEntries(top), []);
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
  const text = TEXT_KEYS.flatMap((key) => {
    const value = payload[key];
    if (typeof value !== 'string') return [];
    // Hidden characters go first, so one cannot split a token past the
    // redaction; redacted before the cut, so a cut never leaves half a token.
    const redacted = redactSecrets(value.slice(0, MAX_TEXT_KEY_CHARS * 2).replace(INVISIBLE, ''));
    return [`${key}: ${cut(redacted, MAX_TEXT_KEY_CHARS)}`];
  })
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
