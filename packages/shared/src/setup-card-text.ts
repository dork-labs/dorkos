/**
 * How a repo's or an agent folder's setup files read on an approval card.
 *
 * A setup file is shown by what it does: its keys, commands, hosts and plain
 * arguments, with a placeholder where a value belongs to the person. Which
 * values those are is decided by where they sit in the parsed file (everything
 * under `env` and `headers`, a URL's sign-in and query, an argument after a
 * flag named like one), not only by what they look like. Script text and
 * commands stay readable (`setup-command-text.ts`), because a person has to
 * read the code they allow.
 *
 * Both sides of the server read it: the computer side builds a card's text with
 * {@link setupValueText}, {@link setupScriptText} and {@link unreadableText}, and
 * the space side runs {@link sweepSetupText} over what it was handed.
 *
 * Pure (no I/O).
 *
 * @module shared/setup-card-text
 */
import { REDACTED } from './secret-text.js';
import {
  maskArguments,
  maskCommand,
  maskKnownVariable,
  maskPrivate,
  maskScriptLines,
  maskUrlSetting,
  maskVariable,
  namesPrivateValue,
} from './setup-command-text.js';

export { maskUrlValues } from './setup-command-text.js';

/** One side of a file: the text that is compared, and the text a card shows, line for line. */
export interface SetupText {
  /** The real content. Compared and digested, never shown. */
  raw: string;
  /** What the card shows. Line `n` stands for line `n` of `raw`. */
  shown: string;
}

/** What a card says in place of a file that does not parse. */
export const UNREADABLE_SETUP_TEXT = "This file can't be read as JSON, so its text isn't shown.";

/** Settings whose value is itself a command, whatever the name sounds like. */
const COMMAND_KEYS = new Set([
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'otelHeadersHelper',
  'proxyAuthHelper',
  'headersHelper',
  'command',
]);

/** Objects whose every value belongs to the person, by normalized key. */
const VALUE_MAPS = new Set([
  'env',
  'environment',
  'envvars',
  'headers',
  'httpheaders',
  'envhttpheaders',
  'requestheaders',
]);

/** Objects keyed by a name somebody chose (a server, an event), so the key says nothing. */
const NAME_MAPS = new Set([
  'mcpservers',
  'hooks',
  'enabledplugins',
  'extraknownmarketplaces',
  'permissions',
]);

/** A key in lower case, without the separators files spell differently. */
function normalized(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/** An object with each value replaced; own keys only, whatever they are called. */
function mapEntries(value: object, replace: (key: string, inner: unknown) => unknown): object {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, inner] of Object.entries(value)) out[key] = replace(key, inner);
  return out;
}

/** Every value under an `env` or `headers` key, with names and shape kept. */
function maskValueMap(value: unknown, name = ''): unknown {
  if (typeof value === 'string') return maskVariable(name, value);
  if (typeof value === 'number' || typeof value === 'boolean') return REDACTED;
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (typeof item !== 'string') return maskValueMap(item, name);
      // The list form: `["NAME=value"]`. A bare word may be the value itself.
      const at = item.indexOf('=');
      return at < 0
        ? maskVariable(name, item)
        : `${item.slice(0, at + 1)}${maskVariable(item.slice(0, at), item.slice(at + 1))}`;
    });
  }
  if (value === null || typeof value !== 'object') return value;
  return mapEntries(value, (key, inner) => maskValueMap(inner, key));
}

/**
 * A parsed setup value with every private value replaced by a stand-in. Keys,
 * order and nesting are unchanged, so its pretty form has the same lines.
 *
 * @param value - Any parsed JSON value.
 * @param command - The program beside it, when `value` is its arguments.
 */
export function maskSetupValue(value: unknown, command?: string): unknown {
  if (typeof value === 'string') return maskCommand(value);
  if (Array.isArray(value)) return maskArguments(value, command, (item) => maskSetupValue(item));
  if (value === null || typeof value !== 'object') return value;
  const beside = (value as Record<string, unknown>).command;
  const program = typeof beside === 'string' ? beside : undefined;
  return mapEntries(value, (key, inner) => {
    const name = normalized(key);
    if (NAME_MAPS.has(name) && inner !== null && typeof inner === 'object') {
      return Array.isArray(inner)
        ? maskSetupValue(inner)
        : mapEntries(inner, (_chosen, item) => maskSetupValue(item));
    }
    // A server or plugin somebody named `env` is still a server.
    if (VALUE_MAPS.has(name)) return maskValueMap(inner);
    if (key === 'args') return maskSetupValue(inner, program);
    if (typeof inner === 'string') {
      const address = maskUrlSetting(key, inner);
      if (address !== undefined) return address;
    }
    if (COMMAND_KEYS.has(key) || !namesPrivateValue(key)) return maskSetupValue(inner);
    if (typeof inner === 'string') return maskPrivate(inner);
    if (typeof inner === 'number') return REDACTED;
    if (Array.isArray(inner) && inner.every((item) => typeof item === 'string')) {
      return inner.map(maskPrivate);
    }
    return maskSetupValue(inner);
  });
}

/**
 * A parsed setup value as a card compares and shows it, pretty-printed.
 *
 * @param value - Any parsed JSON value.
 */
export function setupValueText(value: unknown): SetupText {
  return {
    raw: JSON.stringify(value, null, 2),
    shown: JSON.stringify(maskSetupValue(value), null, 2),
  };
}

/**
 * A script, or any text a person has to read as written, line for line.
 *
 * @param text - The file's text.
 */
export function setupScriptText(text: string): SetupText {
  const shown = maskScriptLines(text.split('\n'));
  return { raw: text, shown: shown.join('\n') };
}

/**
 * A file that does not parse: nothing in it can be placed, so none is shown.
 *
 * @param text - The file's text, compared but never shown.
 */
export function unreadableText(text: string): SetupText {
  // One line on each side: its text is compared as a single value.
  return { raw: JSON.stringify(text), shown: UNREADABLE_SETUP_TEXT };
}

/**
 * Read a setup file as JSON. One byte order mark before it is no part of it.
 *
 * @param text - The file's text.
 * @throws When the text is not JSON.
 */
export function parseSetupJson(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

/**
 * A setup file's text, read as JSON when it is JSON.
 *
 * @param text - The file's text.
 */
export function setupJsonText(text: string): SetupText {
  let value: unknown;
  try {
    value = parseSetupJson(text);
  } catch {
    return unreadableText(text);
  }
  return setupValueText(value);
}

/** A line of pretty JSON, or of its diff, that holds one string: a setting or a list item. */
const STRING_LINE =
  /^([ +-]?)(\s*)(?:"((?:[^"\\]|\\.)*)": )?("(?:[^"\\]|\\.)*")(,?(?: \(value changed\))?)$/;

/** A JSON string's text, or `undefined` when it only looks like one. */
function decoded(literal: string): string | undefined {
  try {
    return JSON.parse(literal) as string;
  } catch {
    return undefined;
  }
}

/**
 * Sweep a setup card's finished text once more, line by line. The space side
 * runs it on what the computer side sent, so a card's text is swept wherever it
 * was built. Text the builders above wrote reads the same after it.
 *
 * @param text - The card's detail.
 */
export function sweepSetupText(text: string): string {
  /** The list item just above, on each side of a diff. */
  const above = { '-': '', '+': '' };
  return text
    .split('\n')
    .map((line) => {
      const [, op = '', indent = '', key, literal = '', tail = ''] = STRING_LINE.exec(line) ?? [];
      const value = literal && decoded(literal);
      if (typeof value !== 'string' || literal === '') {
        above['-'] = above['+'] = '';
        return maskCommand(line);
      }
      const head = `${op}${indent}${key === undefined ? '' : `"${key}": `}`;
      let shown: string;
      if (key !== undefined) {
        shown =
          maskKnownVariable(key, value) ??
          maskUrlSetting(key, value) ??
          (namesPrivateValue(key) && !COMMAND_KEYS.has(key)
            ? maskPrivate(value)
            : maskCommand(value));
      } else {
        const flag = above[op === '-' ? '-' : '+'];
        shown = maskArguments([flag, value], undefined, String)[1] as string;
        if (op !== '+') above['-'] = value;
        if (op !== '-') above['+'] = value;
      }
      return `${head}${shown === value ? literal : JSON.stringify(shown)}${tail}`;
    })
    .join('\n');
}
