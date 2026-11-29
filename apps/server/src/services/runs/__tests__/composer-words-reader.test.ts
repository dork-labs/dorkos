/**
 * One reader of a composer's kept words (spec `turns-survive-restarts` §3.7,
 * T6d, DOR-5505): a `start_turn` payload's `content` is read by
 * `composerWordsOf` alone, and only `SpaceTurnPort.wordsOf` calls it. A source
 * check, because a second reader would work, silently, and could read words a
 * person has since edited in their queue row. Each rule is run against made-up
 * readers below, and each must catch them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../scripts/lib/code-only.mjs';
import { StartPayloadSchema } from '../effects/start-payload.js';

const SERVER_SRC = path.resolve(__dirname, '../../../');
const READER_FILE = 'services/runs/effects/composer-words.ts';
const CALLER_FILE = 'services/runs/turn-port.ts';
/** What a start's own input is called where its words are handed in (never a payload). */
const START_INPUTS = new Set(['input', 'start', 'fields']);
/** What reaches a stored payload: the outbox's store, its payload schema, or its table. */
const REACHES_PAYLOADS = /effect-store|start-payload|\bturnEffects\b|\bturn_effects\b/;

/** Every non-test source file under the server's `src`, relative to it. */
function sources(dir = SERVER_SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path.relative(SERVER_SRC, full).split(path.sep).join('/')]
      : [];
  });
}

/** The ways code reads a `content` field that is not a start's own input. */
function contentReads(code: string): string[] {
  const reads: string[] = [];
  for (const match of code.matchAll(/(\w+)\??\.content\b/g)) {
    if (!START_INPUTS.has(match[1]!)) reads.push(match[0]);
  }
  for (const pattern of [
    /\$\.content\b/g,
    /\[\s*['"`]content['"`]\s*\]/g,
    /\{[^}]*\bcontent\b[^}]*\}\s*=[^;]*\bpayload\b/g,
  ]) {
    reads.push(...[...code.matchAll(pattern)].map((match) => match[0]));
  }
  return reads;
}

/** The files whose text matches, as code with comments blanked (lexed only on a raw match). */
function codeMatching(pattern: RegExp): { rel: string; code: string }[] {
  return sources().flatMap((rel) => {
    const text = fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
    if (!pattern.test(text)) return [];
    const { code } = lexWithoutComments(text, rel);
    return pattern.test(code) ? [{ rel, code }] : [];
  });
}

describe('one reader of a start payload’s kept words', () => {
  it('only the space face calls the reader', () => {
    const callers = codeMatching(/\bcomposerWordsOf\s*\(/)
      .map(({ rel }) => rel)
      .filter((rel) => rel !== READER_FILE);
    expect(callers).toEqual([CALLER_FILE]);
  });

  it('no other file that reaches a payload reads a `content` field from it', () => {
    const readers = codeMatching(REACHES_PAYLOADS)
      .filter(({ rel }) => rel !== READER_FILE)
      .flatMap(({ rel, code }) => contentReads(code).map((read) => `${rel}: ${read}`));
    expect(readers).toEqual([]);
  });

  it('catches made-up readers', () => {
    expect(contentReads('const words = effect.payload.content;')).toHaveLength(1);
    expect(contentReads('const w = parsed.data?.content;')).toHaveLength(1);
    expect(contentReads("sql`json_extract(payload_json, '$.content')`")).toHaveLength(1);
    expect(contentReads("const w = payload['content'];")).toHaveLength(1);
    expect(contentReads('const { content } = effect.payload;')).toHaveLength(1);
    expect(contentReads('this.words.set(run.id, start.content);')).toEqual([]);
  });

  it('a payload parsed with its schema never carries the words', () => {
    const parsed = StartPayloadSchema.parse({ tier: 'owner', content: 'kept for a while' });
    expect(parsed).toEqual({ tier: 'owner' });
  });
});
