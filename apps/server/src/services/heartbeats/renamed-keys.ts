/**
 * Heartbeat keys an earlier release stored under a retired word, read under
 * the current one.
 *
 * A beat stores what it saw (`heartbeat_agent_state.lastChangeKeys`) and what
 * it raised (`heartbeat_outbox` and `heartbeat_report_items` keys and `about`
 * lists), and the next beat compares against them. `commitment:<id>`,
 * `stalled:commitment:<id>` and the `commitment-*` signals became `todo`
 * (DOR-5699), so without this map the first beat after the upgrade would read
 * every open to-do as new and raise it again. Stored rows are never rewritten:
 * every reader maps on the way in, the way `RENAMED_GATHERERS` maps an old
 * watch name (`packages/shared/src/heartbeat-schemas.ts`).
 *
 * @module services/heartbeats/renamed-keys
 */

/** Old change-key word → current, after any `triage:` or `stalled:` wrapper. */
const RENAMED_KEY_WORDS: Readonly<Record<string, string>> = { commitment: 'todo' };

/** Old signal → current. A standing key ends in its signal (`<key>|<signal>`). */
const RENAMED_SIGNALS: Readonly<Record<string, string>> = {
  'commitment-due': 'todo-due',
  'commitment-start': 'todo-start',
  'commitment-overdue': 'todo-overdue',
};

/** One `|`-separated part of a key: wrappers, then the word, then the fact. */
const KEY_PART = /^((?:triage:|stalled:)*)([a-z-]+)(:.*)$/;

/** One part, with every word in `words` swapped. */
function swapPart(
  part: string,
  words: Readonly<Record<string, string>>,
  signals: Readonly<Record<string, string>>
): string {
  if (Object.hasOwn(signals, part)) return signals[part]!;
  const match = KEY_PART.exec(part);
  if (!match) return part;
  const [, wrappers, word, rest] = match;
  return Object.hasOwn(words, word!) ? `${wrappers}${words[word!]}${rest}` : part;
}

/** A whole key, part by part. */
function swapKey(
  key: string,
  words: Readonly<Record<string, string>>,
  signals: Readonly<Record<string, string>>
): string {
  return key
    .split('|')
    .map((part) => swapPart(part, words, signals))
    .join('|');
}

const invert = (map: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(map).map(([from, to]) => [to, from]));
const OLD_KEY_WORDS = invert(RENAMED_KEY_WORDS);
const OLD_SIGNALS = invert(RENAMED_SIGNALS);

/**
 * A stored key, read under the current names. A key with no old word comes back as it was.
 *
 * @param key - A change key, standing key, raise key or report-item key as stored.
 */
export function currentKey(key: string): string {
  return swapKey(key, RENAMED_KEY_WORDS, RENAMED_SIGNALS);
}

/**
 * A stored JSON array of keys, read under the current names; none when it is
 * absent or not an array of strings.
 *
 * @param raw - The stored JSON (`lastChangeKeys`, an `about` list).
 */
export function readStoredKeys(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string').map(currentKey)
      : [];
  } catch {
    return [];
  }
}

/**
 * Every way a key may have been stored: as given, under the current names, and
 * under the old ones. A raise key made from its `about` keys is those keys
 * sorted and joined, and the rename changes their order, so the old spelling is
 * offered sorted too.
 *
 * @param key - A raise key, in either names (an agent may still hold an old one).
 */
export function storedSpellings(key: string): string[] {
  const current = currentKey(key);
  const old = swapKey(current, OLD_KEY_WORDS, OLD_SIGNALS);
  return [...new Set([key, current, old, old.split('|').sort().join('|')])];
}

/**
 * {@link storedSpellings} for a list of keys.
 *
 * @param keys - Raise keys, in either names.
 */
export function storedSpellingsOf(keys: readonly string[]): string[] {
  return [...new Set(keys.flatMap(storedSpellings))];
}
