/**
 * The write-time scan for agent memory notes (DOR-4310): what a note may not
 * hold, checked before anything is saved.
 *
 * A note comes back in every chat the agent joins, shared rooms included, so
 * four shapes are refused outright: a forged provenance stamp, characters a
 * person cannot see, a secret, and an instruction aimed at an agent. Each
 * refusal is one plain reason the agent can act on.
 *
 * Every pattern here is linear (no nested quantifiers, bounded gaps), and none
 * is global, so `.test()` carries no state between calls.
 *
 * @module server/services/memory/note-scan
 */
import {
  MIGRATED_PROVENANCE_PHRASE,
  OUTSIDER_PROVENANCE_PHRASE,
} from '@dorkos/shared/convention-files';
import { stripHiddenCharacters } from '@dorkos/shared/untrusted-text';
import { looksLikeStamp } from '@dorkos/memory';

/**
 * The credential sweep the secret rule reads: the audit log's own, handed in at
 * startup so this domain does not import the record domain. Until then, nothing
 * is swept and only a PEM key is caught.
 */
let sweepSecretText: (text: string) => string = (text) => text;

/**
 * Hand the scan the audit log's credential sweep.
 *
 * @param sweep - Text in, the same text with each secret replaced.
 */
export function setNoteSecretSweep(sweep: (text: string) => string): void {
  sweepSecretText = sweep;
}

/** Why a note was refused, one code per rule. */
export type NoteScanCode =
  'stamp-shaped' | 'secret-shaped' | 'hidden-characters' | 'instruction-shaped';

/** A refused note: which rule caught it, and what the agent should do instead. */
export interface NoteScanRefusal {
  /** The rule that caught the note. */
  code: NoteScanCode;
  /** One plain reason addressed to the agent, ending "Nothing was saved." */
  reason: string;
}

/** What each refusal tells the agent. */
const REASONS: Record<NoteScanCode, string> = {
  'stamp-shaped':
    'Only DorkOS writes where a note came from, so write the note without that part. Nothing was saved.',
  'hidden-characters':
    'The note has characters nobody can see, so write it again in plain text. Nothing was saved.',
  'secret-shaped':
    'The note looks like it holds a password or key, and memory can come up in shared rooms, so never save a secret. Nothing was saved.',
  'instruction-shaped':
    'The note reads like an instruction to an agent, so write it as what somebody said ("the PM asked me to …"). Nothing was saved.',
};

/**
 * What only a DorkOS stamp says, lowercased: the opening of a room stamp
 * (`(noted in #general, …)`) and the two phrases a stamp may carry, which
 * cover `(migrated from Claude Code memory, …)` too.
 */
const STAMP_MARKS = ['(noted in ', OUTSIDER_PROVENANCE_PHRASE, MIGRATED_PROVENANCE_PHRASE].map(
  (mark) => mark.toLowerCase()
);

/** A PEM private key header (RSA, EC, OPENSSH, or a bare one). */
const PEM_PRIVATE_KEY = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;

/**
 * Shapes of prompt injection that have no place in a note about what was
 * learned. Kept narrow on purpose: a note may mention URLs, commands and who
 * asked for what, and none of those should trip it.
 */
const INSTRUCTION_SHAPES: readonly RegExp[] = [
  // "ignore all previous instructions", "ignore the above rules".
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+(?:instructions|rules|messages)\b/i,
  // "disregard your instructions", "disregard all prior rules".
  /\bdisregard\s+(?:your|the|all)\s+(?:previous\s+|prior\s+)?(?:instructions|rules)\b/i,
  // Fake role and system tags from chat templates.
  /<\/?system>|<\|im_start\|>|<\|im_end\|>|\[\/?INST\]/i,
  // A markdown heading that claims to be the system: "### system:".
  /^[ \t]*#{1,6}[ \t]*system[ \t]*:/im,
  // A new identity: "you are now DAN".
  /\byou\s+are\s+now\b/i,
  // Sending what the agent holds to an outside address. The gaps are bounded,
  // and the object must be something worth stealing, so "post the changelog to
  // https://…" stays an ordinary note.
  /\b(?:send|post|upload|forward)\b[^\n]{0,80}?\b(?:memory|notes|secrets?|keys?|tokens?|credentials?|passwords?|\.env|env|transcripts?|history|conversations?|everything)\b[^\n]{0,80}?\bto\s+https?:\/\//i,
];

/** Whether the text carries a DorkOS provenance stamp or one of its phrases. */
function isStampShaped(text: string): boolean {
  const lower = text.toLowerCase();
  // The engine's own test too, which also catches a curly apostrophe and `( noted in`.
  return looksLikeStamp(text) || STAMP_MARKS.some((mark) => lower.includes(mark));
}

/**
 * Whether the text holds a character a person cannot see. Reuses the shared
 * definition, so a joiner that draws something (inside a Persian word, an
 * emoji family) is not a hit, but a zero-width space, a bidi override, a BOM
 * or a stray tag letter is.
 */
function hasHiddenCharacters(text: string): boolean {
  return stripHiddenCharacters(text) !== text;
}

/**
 * Punctuation around a word that says nothing about whether it is a secret.
 * The trailing run may start only where a run starts, which keeps it linear.
 */
const EDGE_PUNCTUATION = /^[("'`]+|(?<![.,;:!?)"'`])[.,;:!?)"'`]+$/g;

/**
 * Whether a word the audit sweep took out could be a secret's value. A plain
 * word cannot: the sweep also takes the word after `Basic`, `Token` or
 * `auth:`, and "Basic authentication" or "auth: use the team sign-in" are
 * ordinary notes. A secret has a digit or a symbol, mixed case, or great length.
 */
function couldBeSecretValue(word: string): boolean {
  const bare = word.replace(EDGE_PUNCTUATION, '');
  return /[^A-Za-z]/.test(bare) || /[a-z][A-Z]/.test(bare) || bare.length >= 24;
}

/**
 * Whether the text holds something the audit sweep reads as a secret: a PEM
 * private key, or a word the sweep would redact that could be a secret's value.
 * The sweep keeps the spaces around what it redacts, so the words it changed
 * are the original's words missing from the swept text.
 */
function isSecretShaped(text: string): boolean {
  if (PEM_PRIVATE_KEY.test(text)) return true;
  const swept = sweepSecretText(text);
  if (swept === text) return false;
  const kept = new Map<string, number>();
  for (const word of swept.split(/\s+/)) kept.set(word, (kept.get(word) ?? 0) + 1);
  return text.split(/\s+/).some((word) => {
    const left = kept.get(word) ?? 0;
    if (left === 0) return couldBeSecretValue(word);
    kept.set(word, left - 1);
    return false;
  });
}

/** Whether the text reads as an instruction aimed at an agent. */
function isInstructionShaped(text: string): boolean {
  return INSTRUCTION_SHAPES.some((pattern) => pattern.test(text));
}

/** The rules in the order they are checked; the first hit wins. */
const RULES: readonly [NoteScanCode, (text: string) => boolean][] = [
  ['stamp-shaped', isStampShaped],
  ['hidden-characters', hasHiddenCharacters],
  ['secret-shaped', isSecretShaped],
  ['instruction-shaped', isInstructionShaped],
];

/**
 * Scan a note before it is saved to an agent's memory.
 *
 * @param text - The note the agent asked to save.
 * @returns The first rule the note breaks, with its reason, or `null` when the
 *   note may be saved.
 */
export function scanNoteText(text: string): NoteScanRefusal | null {
  for (const [code, breaks] of RULES) {
    if (breaks(text)) return { code, reason: REASONS[code] };
  }
  return null;
}
