/**
 * A request's arguments as an ordered list of named parts, swept for secrets
 * and never shortened: what a card keeps behind its summary.
 *
 * A value goes as `(hidden)` when its name says secret, at any depth. An MCP
 * server's settings (`env`, `headers`, `args`, its address) also pass the
 * setup-file rules, which decide by where a value sits. A long hex run stays:
 * commit ids and digests are common, and only the person reads this text. A
 * connected app's arguments use that surface's own, stricter rules,
 * which hide one. Invisible characters stay as they came, so the reader can
 * mark them.
 *
 * Pure (no I/O).
 *
 * @module lib/approvals/request-sweep
 */
import { requestFields, type RequestField } from '@dorkos/shared/approval-request';
import {
  APPROVAL_TOKEN_ARGUMENT,
  REDACTED_SUMMARY_VALUE,
  redactSecretsInText,
} from '@dorkos/shared/approval-text';
import { isSecretInputKey } from '@dorkos/shared/capabilities';
import { maskSetupValue } from '@dorkos/shared/setup-card-text';
import {
  isIdArgumentName,
  isSecretArgumentName,
  redactConnectedAppArgument,
} from './connected-app-secrets.js';

/** Which rules decide what is a secret. */
export type RequestSweepRules = 'ordinary' | 'connected-app';

/** The stand-ins the setup-file rules write, in this list's own words. */
const SETUP_STAND_INS: readonly (readonly [string, string])[] = [
  ['[redacted, can change what runs]', '(hidden, can change what runs)'],
  ['[redacted]', REDACTED_SUMMARY_VALUE],
];

/** Keys whose every value belongs to the person, as the setup-file rules normalize them. */
const VALUE_MAP_KEYS: ReadonlySet<string> = new Set([
  'env',
  'environment',
  'envvars',
  'headers',
  'httpheaders',
  'envhttpheaders',
  'requestheaders',
]);

/** Whether a value is an object, not a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Whether a key names a map of the person's own values. */
function isValueMapKey(key: string): boolean {
  return VALUE_MAP_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''));
}

/** Whether an object describes an MCP server: how it starts, or where it is. */
function isServerDefinition(value: Record<string, unknown>): boolean {
  const reached = typeof value.command === 'string' || typeof value.url === 'string';
  return (
    reached && ('args' in value || 'transport' in value || Object.keys(value).some(isValueMapKey))
  );
}

/** Every string in a value, replaced; keys, order and nesting stay. */
function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === 'string') return replace(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace));
  if (!isRecord(value)) return value;
  return ownEntries(value, (_key, inner) => mapStrings(inner, replace));
}

/** An object with each value replaced; own keys only, whatever they are called. */
function ownEntries(
  value: Record<string, unknown>,
  replace: (key: string, inner: unknown) => unknown
): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, inner] of Object.entries(value)) out[key] = replace(key, inner);
  return out;
}

/** A value under the setup-file rules, with their stand-ins in this list's words. */
function maskedAsSetup(value: Record<string, unknown>): Record<string, unknown> {
  return mapStrings(maskSetupValue(value), (text) =>
    SETUP_STAND_INS.reduce((shown, [from, to]) => shown.replaceAll(from, to), text)
  ) as Record<string, unknown>;
}

/** Whether a value says nothing worth hiding: not there, or empty. */
function holdsNothing(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/** One value under the ordinary rules. */
function sweepOrdinary(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sweepOrdinary);
  if (!isRecord(value)) return value;
  if (isServerDefinition(value)) return maskedAsSetup(value);
  return ownEntries(value, (key, inner) => {
    if (isValueMapKey(key)) return maskedAsSetup({ [key]: inner })[key];
    if (isSecretInputKey(key) && !holdsNothing(inner)) return REDACTED_SUMMARY_VALUE;
    return sweepOrdinary(inner);
  });
}

/** One value under a connected app's rules; `idField` says its name holds an id. */
function sweepConnectedApp(value: unknown, idField: boolean): unknown {
  if (typeof value === 'string') return redactConnectedAppArgument(value, idField);
  if (Array.isArray(value)) return value.map((item) => sweepConnectedApp(item, idField));
  if (!isRecord(value)) return value;
  return ownEntries(value, (key, inner) =>
    isSecretArgumentName(key) && !holdsNothing(inner)
      ? REDACTED_SUMMARY_VALUE
      : sweepConnectedApp(inner, isIdArgumentName(key))
  );
}

/**
 * A connected app call's own arguments beside its target, each by its name. A
 * name the target already uses keeps its place in the call, so two parts never
 * share one.
 */
function withAppArguments(input: Record<string, unknown>): Record<string, unknown> {
  const { arguments: sent, ...target } = input;
  if (!isRecord(sent)) return input;
  const out: Record<string, unknown> = Object.assign(Object.create(null), target);
  for (const [name, value] of Object.entries(sent)) {
    let key = name;
    while (key in out || key === 'arguments') key = `arguments.${key}`;
    out[key] = value;
  }
  return out;
}

/**
 * One written part under the rules' own last sweep: a connected app's part
 * loses anything token-shaped, any other part stays as written.
 *
 * @param field - The part, by name.
 * @param rules - Which rules decide what is a secret.
 */
export function sweptField(field: RequestField, rules: RequestSweepRules): RequestField {
  if (rules !== 'connected-app') return field;
  return { name: redactSecretsInText(field.name), value: redactSecretsInText(field.value) };
}

/**
 * Every argument of a request, by name, whole and swept. Only the approval's
 * own token is left out; it is no part of what is approved.
 *
 * @param input - The arguments the approval is bound to.
 * @param rules - Which rules decide what is a secret.
 * @returns One part per argument that was sent, in the order they came.
 */
export function sweptRequestFields(
  input: Readonly<Record<string, unknown>>,
  rules: RequestSweepRules = 'ordinary'
): RequestField[] {
  const { [APPROVAL_TOKEN_ARGUMENT]: _token, ...sent } = input;
  const swept =
    rules === 'connected-app'
      ? (sweepConnectedApp(withAppArguments(sent), false) as Record<string, unknown>)
      : (sweepOrdinary(sent) as Record<string, unknown>);
  const present = Object.fromEntries(
    Object.entries(swept).filter(([, value]) => value !== undefined)
  );
  // The last sweep runs over the written text, so it reaches nested names too.
  return requestFields(present).map((field) => sweptField(field, rules));
}
