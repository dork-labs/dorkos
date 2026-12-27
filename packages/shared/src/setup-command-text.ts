/**
 * How commands, arguments and script lines read on a setup card
 * (`setup-card-text.ts`).
 *
 * What runs stays readable, since a person decides from this text whether it may.
 * {@link REDACTED} stands for one plain word, or a header's value. A value in a
 * private place that could hold more than that reads {@link REDACTED_CODE}, and
 * anything else stays as written.
 *
 * Text is read the way a shell splits it (words, quotes, operators), so a value
 * ends where its word ends. Every pattern is bounded.
 *
 * @module shared/setup-command-text
 */
import { REDACTED } from './secret-text.js';
import {
  CONTAINER_PROGRAMS,
  DATABASE_PROGRAMS,
  HOST,
  HOST_NAMES,
  HTTP_PROGRAMS,
  maskKeyShapes,
  namesFile,
  namesPrivateValue,
  PACKAGE_NAMES,
  RUN_NAMES,
  RUN_WORDS,
  RUNNERS,
  SHELLS,
  WRAPPERS,
} from './setup-command-names.js';

export { namesPrivateValue };

/** The stand-in for a value that could change what runs, so the reader knows to look. */
export const REDACTED_CODE = '[redacted, can change what runs]';

/** A stand-in already written. */
const STAND_IN = /\[redacted(?:, can change what runs)?\]/;
/** A reference to a variable, which names a value without holding it. */
const REFERENCE =
  /^(?:(?:Bearer|Basic|Token) )?\$(?:\{[A-Za-z_]\w{0,127}\}|[A-Za-z_]\w{0,127}|\d)$/;
/** One plain word: nothing a shell or a language would act on. */
const PLAIN_WORD = /^[\w.~+/=%@:!#^*?-]+$/;
/** A header's value may also hold spaces, commas and quotes. */
const PLAIN_HEADER = /^[\w.~+/=%@:,!#^*? "'-]+$/;
/** Text that runs a command where it stands. */
const SUBSTITUTION = /\$\(|`|<\(/;
/** Text a shell acts on. */
const SHELL_TEXT = /[;|<>()`$\n]/;

const FLAG = /^--?[A-Za-z][\w.-]{0,63}$/;
/** Flags that name a private thing without taking it as their value. */
const NOT_A_VALUE_FLAG =
  /^-{1,2}no-|(?:stdin|file|path|dir|command|cmd|helper|env|name|type|url|endpoint)$/i;
const ASSIGNED = /^(--?[A-Za-z][\w.-]{0,63}|[A-Za-z_][\w.-]{0,127})([=:])(?![=>])/;

/** What a flag says about the word after it. */
type FlagKind = 'env' | 'header' | 'user' | 'secret';

/** A URL: its scheme, sign-in, host and path, query and fragment. */
const URL_IN_TEXT =
  /((?:\b[a-z][a-z0-9+.-]{0,31}:|(?<![\w:/.]))\/\/)([^\s/?#"'<>\\]{0,1024}@)?([^\s?#"'<>\\]{0,4096})(\?[^\s#"'<>]*)?(#[^\s"'<>]*)?/gi;

/** An id in an address: a UUID, or a long run of hex that is not a pinned commit. */
const ID_IN_PATH =
  /(?<=\/)(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?![0-9a-f]{40}\/)[0-9a-f]{24,256})(?=\/|$)/gi;

/** Text that is one address and nothing else. */
const WHOLE_URL = /^[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>`]+$/i;

/** Text that stays as it is: nothing, a reference, the start of a substitution, or a stand-in. */
function holdsNothing(value: string): boolean {
  return value === '' || value === '$' || REFERENCE.test(value) || STAND_IN.test(value);
}

/** A URL part's stand-in. */
function urlPart(value: string): string {
  if (holdsNothing(value)) return value;
  return SHELL_TEXT.test(value) ? REDACTED_CODE : REDACTED;
}

/** A query with its names kept and its values replaced; one with no `=` is all value. */
function maskQuery(query: string): string {
  const parts = query.slice(1).split('&');
  return `?${parts
    .map((part) => {
      const at = part.indexOf('=');
      return at < 0 ? urlPart(part) : `${part.slice(0, at + 1)}${urlPart(part.slice(at + 1))}`;
    })
    .join('&')}`;
}

/**
 * Show a URL without its sign-in, its query values, its fragment or an id in its
 * path. The scheme, host, the rest of the path and query names stay.
 *
 * @param text - Text that may hold URLs.
 */
export function maskUrlValues(text: string): string {
  return text.replace(
    URL_IN_TEXT,
    (_match, scheme: string, signIn?: string, place?: string, query?: string, fragment?: string) =>
      [
        scheme,
        signIn ? `${urlPart(signIn.slice(0, -1))}@` : '',
        maskKeyShapes(place ?? '', REDACTED).replace(ID_IN_PATH, REDACTED),
        query ? maskQuery(query) : '',
        fragment && fragment.length > 1 ? `#${urlPart(fragment.slice(1))}` : (fragment ?? ''),
      ].join('')
  );
}

/**
 * A setting that is one address, or `undefined` when its name or value says it
 * is not. No shell reads it, so its query runs to the end.
 *
 * @param key - The setting's name.
 * @param value - Its text.
 */
export function maskUrlSetting(key: string, value: string): string | undefined {
  return /(?:url|uri|endpoint)$/i.test(key) && WHOLE_URL.test(value)
    ? maskUrlValues(value)
    : undefined;
}

/** An address by its scheme and host, or `undefined` when it names no host. */
function hostOnly(value: string): string | undefined {
  const parts =
    /^([a-z][a-z0-9+.-]{0,31}:\/\/)?([^\s/?#\\]{0,1024}@)?([\w-]+(?:\.[\w-]+)*(?::\d{1,5})?)(?![\w@:.-])([\s\S]*)$/i.exec(
      value
    );
  if (!parts) return undefined;
  const [, scheme = '', signIn = '', host = '', rest = ''] = parts;
  if (scheme === '' && !HOST.test(host) && !/^localhost(?::\d+)?$/.test(host)) return undefined;
  return `${scheme}${signIn && `${urlPart(signIn.slice(0, -1))}@`}${host}${/^\/?$/.test(rest) ? rest : `/${urlPart(rest)}`}`;
}

/** The value of a variable known by name, or `undefined` for any other name. */
export function maskKnownVariable(name: string, value: string): string | undefined {
  if (holdsNothing(value)) return value;
  if (HOST_NAMES.test(name)) return hostOnly(value);
  if (PACKAGE_NAMES.test(name)) return REDACTED_CODE;
  return RUN_NAMES.test(name) ? maskCommand(value) : undefined;
}

/** Whether a value could be a command or a file to run: an operator, a program or a file in it. */
function couldRun(value: string): boolean {
  if (SHELL_TEXT.test(value) || (value.includes('&') && !WHOLE_URL.test(value))) return true;
  const words = value.split(/[\s,]+/);
  const program = words[0]!.split('/').pop()!;
  return (
    words.some(namesFile) ||
    (words.length > 1 && (RUNNERS.has(program) || WRAPPERS.has(program) || SHELLS.has(program)))
  );
}

/** A variable's value, for the name it is under. */
export function maskVariable(name: string, value: string): string {
  return maskKnownVariable(name, value) ?? (couldRun(value) ? REDACTED_CODE : REDACTED);
}

/** A value in a place that says it is private. Files, packages and commands in it still show. */
export function maskPrivate(value: string): string {
  if (holdsNothing(value)) return value;
  if (SUBSTITUTION.test(value)) return maskCommand(value);
  if (namesFile(value)) return value;
  return PLAIN_WORD.test(value) && !HOST.test(value) ? REDACTED : REDACTED_CODE;
}

/** A value after a private name in code, where an unquoted one may be code itself. */
function maskAssigned(value: string, quoted: boolean): string {
  if (HOST.test(value)) return value;
  const masked = maskPrivate(value);
  // An unquoted list of words is no code by itself.
  return masked === REDACTED_CODE && !quoted && !/^[\w,.-]+$/.test(value) ? value : masked;
}

/** What the reader knows on reaching a word of a command. */
interface Place {
  /** The program running, without its folder; empty before it is known. */
  program: string;
  /** Whether a {@link RUNNERS} program has been given what it runs. */
  started: boolean;
  /** Whether a private value follows somewhere: after `login`, or after `set` and its name. */
  login: boolean;
  setting: boolean;
  previous: string;
  beforePrevious: string;
}

/** Where a command starts, or where the arguments of `command` start. */
function startOf(command = ''): Place {
  const name = command.split('/').pop() ?? '';
  const program = WRAPPERS.has(name) ? '' : name;
  return {
    program,
    started: !RUNNERS.has(program),
    login: false,
    setting: false,
    previous: '',
    beforePrevious: '',
  };
}

/** What a flag says about its value, for the program it is given to. */
function flagKind(flag: string, program: string): FlagKind | undefined {
  if (!FLAG.test(flag)) return undefined;
  if (flag === '--env' || (flag === '-e' && CONTAINER_PROGRAMS.has(program))) return 'env';
  if (flag === '--header' || (flag === '-H' && HTTP_PROGRAMS.has(program))) return 'header';
  if ((flag === '-u' || flag === '--user') && HTTP_PROGRAMS.has(program)) return 'user';
  if (flag === '-p' && CONTAINER_PROGRAMS.has(program)) return undefined;
  if (NOT_A_VALUE_FLAG.test(flag)) return undefined;
  return namesPrivateValue(flag.replace(/^-+/, '')) ? 'secret' : undefined;
}

/** The value a flag takes, replaced by what the flag says it is. */
function maskFlagValue(kind: FlagKind, value: string): string {
  if (kind === 'secret') return maskPrivate(value);
  if (kind === 'env') {
    const named = /^([A-Za-z_]\w{0,127})=([\s\S]*)$/.exec(value);
    if (!named) return maskCommand(value);
    const [, name, inner] = named as unknown as [string, string, string];
    return `${name}=${maskKnownVariable(name, inner) ?? maskPrivate(inner)}`;
  }
  const at = value.indexOf(':');
  if (at < 0) return kind === 'user' ? maskCommand(value) : maskPrivate(value);
  const gap = /^\s*/.exec(value.slice(at + 1))![0];
  const inner = value.slice(at + 1 + gap.length);
  const plain = kind === 'header' && PLAIN_HEADER.test(inner) && !REFERENCE.test(inner);
  return `${value.slice(0, at + 1)}${gap}${plain ? REDACTED : maskPrivate(inner)}`;
}

/** One part of a word: bare text, or what stands between two quotes. */
interface Segment {
  quote: string;
  text: string;
}

const SEGMENT = /"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^"']+|["'])/g;

/** A word's parts, in order. */
function segmentsOf(word: string): Segment[] {
  return [...word.matchAll(SEGMENT)].map((match) =>
    match[1] !== undefined
      ? { quote: '"', text: match[1] }
      : match[2] !== undefined
        ? { quote: "'", text: match[2] }
        : { quote: '', text: match[3]! }
  );
}

/** Rewrite a word's value, keeping its quotes when one pair holds all of it. */
function rewrite(word: string, mask: (value: string, quoted: boolean) => string): string {
  const segments = segmentsOf(word);
  if (segments.length === 1) {
    const { quote, text } = segments[0]!;
    return `${quote}${mask(text, quote !== '')}${quote}`;
  }
  const whole = segments.map(({ text }) => text).join('');
  const masked = mask(
    whole,
    segments.some(({ quote }) => quote !== '')
  );
  return masked === whole ? word : masked;
}

/** A string literal inside a command: a header or cookie by name, otherwise read as a command. */
function maskQuoted(text: string, quote: string, depth: number): string {
  if (depth >= 4) return text;
  if (quote === '"' && text.includes('\\"')) {
    // A string inside a string: read it as the inner program does, then put it back.
    const inner = text.replace(/\\(["\\])/g, '$1');
    const again = (plain: string) => plain.replace(/["\\]/g, '\\$&');
    if (again(inner) === text) return again(maskCommand(inner, undefined, depth + 1));
  }
  const header = /^((?:Set-)?Cookie|[A-Za-z][\w-]{0,127}):(\s{0,8})(\S[^\n]*)$/i.exec(text);
  if (header) {
    const [, name, gap, value] = header as unknown as [string, string, string, string];
    if (/cookie$/i.test(name)) {
      return `${name}:${gap}${maskFlagValue('header', `:${value}`).slice(1)}`;
    }
    if (namesPrivateValue(name) && !/\s/.test(value)) {
      return `${name}:${gap}${maskAssigned(value, true)}`;
    }
  }
  return maskCommand(text, undefined, depth + 1);
}

/** Whether a word is a private name, with or without quotes. */
function isPrivateName(word: string | undefined): boolean {
  const bare = word?.replace(/^["']|["']$/g, '');
  return !!bare && /^[\w.-]{1,128}$/.test(bare) && namesPrivateValue(bare);
}

/** Whether a word's place makes it a private value: `KEY = value`, `key: value`, `"key": value`. */
function followsName({ previous, beforePrevious }: Place): boolean {
  return isPrivateName(
    previous === '=' || previous === ':' ? beforePrevious : /^(.+):$/.exec(previous)?.[1]
  );
}

/** One word of a command as the card shows it. `called` says a `(` follows. */
function maskWord(word: string, place: Place, called: boolean, depth: number): string {
  const { program, previous } = place;
  const loud = (text: string) =>
    program === '' || !place.started ? text.replaceAll(REDACTED, REDACTED_CODE) : text;

  const kind = word.startsWith('-') ? undefined : flagKind(previous, program);
  if (kind) return loud(rewrite(word, (value) => maskFlagValue(kind, value)));
  if (place.setting && !word.startsWith('-')) return rewrite(word, maskPrivate);
  const glued = /^(-[eHu])(?=[^=-])([\s\S]+)$/.exec(word);
  const gluedKind = glued && flagKind(glued[1]!, program);
  if (gluedKind) {
    return `${glued[1]}${rewrite(glued[2]!, (value) => maskFlagValue(gluedKind, value))}`;
  }
  if (DATABASE_PROGRAMS.has(program) && /^-p./.test(word)) {
    return `-p${rewrite(word.slice(2), maskPrivate)}`;
  }
  if (place.login && previous === '-p') return rewrite(word, maskPrivate);
  // `env["KEY"]="value"`: the name stood between brackets.
  if (/^=["']/.test(word) && /^["']/.test(previous) && isPrivateName(previous)) {
    return `=${rewrite(word.slice(1), (value) => maskAssigned(value, true))}`;
  }

  const assigned = ASSIGNED.exec(word);
  if (assigned) {
    const [head, name, sign] = assigned as unknown as [string, string, string];
    const rest = word.slice(head.length);
    if (name.startsWith('-')) {
      const own = sign === '=' ? flagKind(name, program) : undefined;
      if (own) return head + rewrite(rest, (value) => maskFlagValue(own, value));
    } else if (rest !== '' && namesPrivateValue(name) && !(called && !/["']$/.test(rest))) {
      return (
        head +
        rewrite(rest, (value, quoted) =>
          sign === ':' && !quoted && !/\d/.test(value) ? value : maskAssigned(value, quoted)
        )
      );
    }
  }
  if (followsName(place) && !called) {
    const [, value, tail] = /^([\s\S]*?)(,?)$/.exec(word) as unknown as [string, string, string];
    const masked = rewrite(value, (inner, quoted) =>
      quoted || /\d/.test(inner) ? maskAssigned(inner, quoted) : inner
    );
    if (masked !== value) return masked + tail;
  }
  if (/^(?:[Bb]earer|[Bb]asic|Token)$/.test(previous) && /\d|^.{20}/.test(word)) {
    return rewrite(word, (value) => maskAssigned(value, false));
  }
  return segmentsOf(word)
    .map(({ quote, text }, index, all) => {
      if (!quote) return maskKeyShapes(maskUrlValues(text), loud(REDACTED));
      // `"key":"value"`, written without a space.
      const named =
        all[index - 1]?.text === ':' &&
        all[index - 2]?.quote &&
        isPrivateName(all[index - 2]!.text);
      return `${quote}${named ? maskAssigned(text, true) : maskQuoted(text, quote, depth)}${quote}`;
    })
    .join('');
}

/** Note a word as read, so the next one knows its place. */
function pass(place: Place, word: string): void {
  const plain = !word.startsWith('-');
  if (place.program === '') {
    const before =
      !plain ||
      WRAPPERS.has(word) ||
      // `NAME=value`, the seconds of `timeout`, the user of `sudo -u`, the `/c` of `cmd`.
      /^(?:[A-Za-z_]\w*=.*|\d+[smhd]?|\/[a-z])$/is.test(word) ||
      /^-[ugC]$/.test(place.previous);
    if (!before) Object.assign(place, startOf(word));
  } else if (plain && !place.started) {
    const takesValue =
      /^(?:-[pr]|--(?:package|require|import|loader|with|python))$/.test(place.previous) ||
      flagKind(place.previous, place.program);
    if (!takesValue && !RUN_WORDS.has(word)) {
      // What it runs may be a program with flags of its own.
      const next = startOf(word.replace(/(?<=.)@.*$/s, ''));
      const known = [HTTP_PROGRAMS, CONTAINER_PROGRAMS, DATABASE_PROGRAMS, RUNNERS];
      if (known.some((programs) => programs.has(next.program))) Object.assign(place, next);
      else place.started = true;
    }
  }
  if (CONTAINER_PROGRAMS.has(place.program) && word === 'login') place.login = true;
  if (place.previous === 'set' && isPrivateName(word)) place.setting = true;
  place.beforePrevious = place.previous;
  place.previous = word;
}

/** A stand-in, a gap, an operator, or a word with its quoted parts. */
const TOKEN =
  /(\[redacted(?:, can change what runs)?\])|((?:[^\S\n]|\\\n)+)|([;|&<>()[\]{}`\n])|((?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\$\{[^{}\s]{0,256}\}|\\[\s\S]|[^\s;|&<>()[\]{}`"'\\])+)|([\s\S])/g;

/**
 * One command, argument or line of code, readable, with private values replaced.
 *
 * @param text - The text as written.
 * @param place - Where it starts, when it is an argument of a known program.
 * @param depth - How many quotes deep it stands.
 */
export function maskCommand(text: string, place: Place = startOf(), depth = 0): string {
  return readCommand(text, place, depth).shown;
}

/**
 * A script, line for line. A line that ends in a backslash goes on in the next.
 *
 * @param lines - The script's lines.
 */
export function maskScriptLines(lines: readonly string[]): string[] {
  let place = startOf();
  return lines.map((line) => {
    const { shown, at } = readCommand(line, place, 0);
    place = /(?<!\\)(?:\\\\)*\\$/.test(line) ? at : startOf();
    return shown;
  });
}

/** {@link maskCommand}'s work, with the place it ended in. */
function readCommand(text: string, place: Place, depth: number): { shown: string; at: Place } {
  let at = place;
  let afterQuery = false;
  let out = '';
  for (const match of text.matchAll(TOKEN)) {
    const [token, standIn, gap, operator, word] = match;
    if (word !== undefined) {
      const called = text[match.index + token.length] === '(';
      // `&name=value` or `;name=value` straight after a URL is more of its query, or a variable a shell sets.
      const query: RegExpExecArray | null = afterQuery
        ? /^([\w.-]+)=([^\s"'\\]+)$/.exec(word)
        : null;
      out += query
        ? `${query[1]}=${maskKnownVariable(query[1]!, query[2]!) ?? maskPrivate(query[2]!)}`
        : maskWord(word, at, called, depth);
      const address = word.indexOf('://');
      afterQuery = query !== null || (address >= 0 && word.includes('?', address));
      pass(at, word);
      continue;
    }
    out += token;
    if (standIn !== undefined) pass(at, token);
    if (gap !== undefined) afterQuery = false;
    if (operator !== undefined) {
      if (operator !== '&' && operator !== ';') afterQuery = false;
      if (/[;|&(`\n]/.test(operator)) at = startOf();
    }
  }
  return { shown: out, at };
}

/** Stands for the program when a list of arguments comes without one. */
const UNNAMED = 'arguments';

/**
 * A list of arguments, each read with the ones before it: `--flag`, then its value.
 *
 * @param args - The list; anything in it that is not text goes to `other`.
 * @param command - The program they are given to, when the setting names it.
 * @param other - Masks an item that is not text.
 */
export function maskArguments(
  args: readonly unknown[],
  command: string | undefined,
  other: (item: unknown) => unknown
): unknown[] {
  const place = startOf(command);
  // With no program named, nothing says what the first word is.
  if (command === undefined) place.program = UNNAMED;
  return args.map((item) => {
    if (typeof item !== 'string') return other(item);
    const masked = maskArgument(item, place);
    pass(place, item);
    return masked;
  });
}

/** `Name=value`, or several with semicolons between them, as a connection string has. */
const NAMED_VALUES =
  /^\s*[A-Za-z_][\w .-]{0,127}=[^;]*(?:;\s*[A-Za-z_][\w .-]{0,127}=[^;]*)*;?\s*$/;

/** One argument: already a whole word, so its spaces and quotes are its own. */
function maskArgument(item: string, place: Place): string {
  const { program, previous } = place;
  if (/^-[a-z]{0,3}c$/.test(previous) && (SHELLS.has(program) || program === UNNAMED)) {
    return maskCommand(item);
  }
  const quiet = (text: string) => (place.started ? text : text.replaceAll(REDACTED, REDACTED_CODE));
  const kind = item.startsWith('-') ? undefined : flagKind(previous, program);
  if (kind) return quiet(maskFlagValue(kind, item));
  const assigned = /^(--?[A-Za-z][\w.-]{0,63})=([\s\S]*)$/.exec(item);
  const own = assigned && flagKind(assigned[1]!, program);
  if (own) return `${assigned[1]}=${maskFlagValue(own, assigned[2]!)}`;
  const glued = /^(-[eHu])(?=[^=-])([\s\S]+)$/.exec(item);
  const gluedKind = glued && flagKind(glued[1]!, program);
  if (gluedKind) return `${glued[1]}${maskFlagValue(gluedKind, glued[2]!)}`;
  if (/\s/.test(item) && NAMED_VALUES.test(item)) {
    let named = false;
    const masked = item.replace(/([^;=]+)=([^;]*)/g, (part, name: string, value: string) => {
      if (!isPrivateName(name.trim().replaceAll(' ', '_'))) return maskCommand(part);
      named = true;
      return `${name}=${maskPrivate(value)}`;
    });
    if (named) return masked;
  }
  // Its own copy: a line inside one argument moves no other argument's place.
  return maskCommand(item, { ...place });
}
