/**
 * The one line `dorkos ask` prints the first time it sends with a key (spec
 * `send-to-an-agent` §7.4): who the server says is sending, and at what level,
 * read from the `202`'s `caller` field with no other call.
 *
 * It is said once per key. What is remembered is the first 16 hex characters of
 * the key's SHA-256, one per line in `<dork home>/ask-keys-told`: enough to tell
 * keys apart, never the key. A send with no key (the person) prints nothing.
 *
 * @module commands/ask/first-run-line
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentSendAnswer } from '@dorkos/shared/agent-send-schemas';
import { programLevelName, type ProgramLevel } from '@dorkos/shared/program-schemas';
import { readSavedApiKey, resolveApiKey } from '../../lib/api-client.js';
import { resolveDorkHome } from '../../lib/dork-home.js';
import { plainFor } from './plain-text.js';

/** The file under the dork home that holds which keys were told. */
const TOLD_FILE_NAME = 'ask-keys-told';

/** How many hex characters of the key's SHA-256 are kept. */
const TAG_LENGTH = 16;

/** The line for the command line's own saved key, which always runs at the lowest level. */
const SAVED_KEY_LINE =
  "This command line's own key runs at the lowest level. Make a separate key in Settings to do more.";

/**
 * The line for a send's caller, or `null` when there is nothing to say.
 *
 * @param caller - The `202`'s `caller` field.
 * @param savedKey - Whether the key sent is the one saved in `<dork home>/api-key`.
 */
function lineFor(caller: AgentSendAnswer['caller'], savedKey: boolean): string | null {
  if (caller.kind !== 'program') return null;
  if (savedKey) return SAVED_KEY_LINE;
  const level = programLevelName(caller.level as ProgramLevel | null);
  return `Sending as ${caller.name}, at ${level}. The owner changes this in Settings.`;
}

/** Which keys were told, by tag. */
function toldTags(file: string): Set<string> {
  try {
    return new Set(fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}

/**
 * Print the first-run line to stderr, once per key, and remember that it was said.
 *
 * @param caller - The `202`'s `caller` field.
 */
export function sayFirstRunLine(caller: AgentSendAnswer['caller']): void {
  const key = resolveApiKey();
  if (key === null) return;
  const line = lineFor(caller, key === readSavedApiKey());
  if (line === null) return;
  const tag = createHash('sha256').update(key).digest('hex').slice(0, TAG_LENGTH);
  const file = path.join(resolveDorkHome(), TOLD_FILE_NAME);
  if (toldTags(file).has(tag)) return;
  console.error(plainFor(line, process.stderr));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${tag}\n`, { mode: 0o600 });
  } catch {
    // A home that cannot be written to only means the line is said again next time.
  }
}
