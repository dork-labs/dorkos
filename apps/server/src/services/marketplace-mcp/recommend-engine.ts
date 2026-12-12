/**
 * Pure keyword + tag recommendation engine for marketplace entries.
 *
 * Scores `marketplace.json` plugin entries against a free-text context
 * description. Used by the `marketplace_recommend` MCP tool to surface
 * relevant packages without ML or external infrastructure.
 *
 * Scoring is intentionally simple — keyword + tag matching for v1. Per the
 * spec non-goals, ML-based recommendations are deferred. Words are compared
 * after a light suffix-stripping step, so a sparse task ("reviewing",
 * "errors", "deploys") still meets a package worded "reviewer", "error" or
 * "deploy" (DOR-2855).
 *
 * @module services/marketplace-mcp/recommend-engine
 */

import type { MarketplaceJsonEntry } from '@dorkos/marketplace';

/**
 * A single scored recommendation result returned by {@link recommend}.
 */
export interface ScoredRecommendation {
  /** The original marketplace entry that was scored. */
  entry: MarketplaceJsonEntry;
  /** Source marketplace name (e.g., `community`, `personal`). */
  marketplace: string;
  /** Aggregate relevance score; higher is more relevant. */
  score: number;
  /** Human-readable explanation of why the entry matched. */
  reason: string;
}

/**
 * Stopwords removed during tokenization, and never counted as a match in an
 * entry's text. Kept intentionally small — the goal is to drop function words
 * and request filler ("can you help me…") that contribute no semantic signal,
 * not to do full NLP normalization.
 */
const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'in',
  'on',
  'of',
  'for',
  'and',
  'to',
  'my',
  'is',
  'it',
  'with',
  'that',
  'this',
  'i',
  'me',
  'we',
  'us',
  'or',
  'be',
  'as',
  'at',
  'not',
  'are',
  'can',
  'you',
  'your',
  'our',
  'from',
  'into',
  'have',
  'has',
  'want',
  'need',
  'help',
  'please',
  'some',
  'would',
  'like',
  'how',
  'what',
  'any',
]);

/** Minimum length for a token to be retained. */
const MIN_TOKEN_LENGTH = 3;

/** Shortest stem the suffix stripper may leave behind. */
const MIN_STEM_LENGTH = 3;

/**
 * Suffixes {@link stem} strips, longest first. Only the first that leaves a
 * stem of at least {@link MIN_STEM_LENGTH} characters is removed.
 */
const SUFFIXES = ['ments', 'ment', 'ings', 'ing', 'ers', 'er', 'ies', 'ied', 'ed', 'es', 's'];

/**
 * Shortest stem a `-ment` suffix may leave, so `comment` and `element` stay
 * whole while `deployment` still becomes `deploy`.
 */
const MIN_MENT_STEM_LENGTH = 4;

/** Suffixes after which a doubled final consonant is undoubled. */
const UNDOUBLING_SUFFIXES = new Set(['ings', 'ing', 'ers', 'er', 'ed']);

/**
 * Shortest token that may match the start of a name word, so a brand written
 * as one word (`postgresql`, `slackbot`) is still found by its short form.
 */
const MIN_PREFIX_LENGTH = 4;

/** Score awarded when a context token matches a word of an entry's name. */
const NAME_MATCH_WEIGHT = 10;

/** Score awarded when a context token matches a word of an entry's description. */
const DESCRIPTION_MATCH_WEIGHT = 3;

/** Score awarded when a context token matches one of an entry's tags or keywords. */
const TAG_MATCH_WEIGHT = 5;

/** Score awarded when a context token matches a word of an entry's category. */
const CATEGORY_MATCH_WEIGHT = 3;

/** Boost applied when an entry that already matched is marked `featured: true`. */
const FEATURED_BOOST = 2;

/**
 * An entry that does not match every context token must score at least this
 * share of the best entry's score to be returned, so a passing mention of one
 * word in a long description does not ride along with a strong match.
 */
const RELATIVE_SCORE_FLOOR = 0.25;

/** Maximum number of reason fragments concatenated into the result. */
const MAX_REASON_FRAGMENTS = 3;

/**
 * Tokenize a free-text context string into lowercase keywords. Strips
 * punctuation, removes stopwords, and drops tokens shorter than three
 * characters. Hyphenated tokens (e.g., `next-js`) and alphanumeric tokens
 * (e.g., `v16`) are preserved as single units.
 *
 * @param context - Free-text input to tokenize
 * @returns Ordered list of normalized tokens
 */
export function tokenize(context: string): string[] {
  return context
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= MIN_TOKEN_LENGTH && !STOPWORDS.has(token));
}

/**
 * Reduce a lowercase word to a rough stem by stripping one common English
 * suffix (`-ing`, `-er`, `-ed`, `-s`, `-ment`, …), so `reviewing`,
 * `reviewer` and `reviews` all become `review`. A doubled final consonant
 * left behind (`running` → `runn`, `shipped` → `shipp`) is undoubled, but
 * never `l`, `s` or `z` (`installed` stays `install`) and never in a
 * three-letter stem (`added` stays `add`). Words ending in `ss`, `us` or `is`
 * (`process`, `status`, `analysis`) keep their final `s`.
 *
 * @param word - A lowercase word with no punctuation
 * @returns The stem; the word itself when no suffix applies
 * @internal Exported for testing.
 */
export function stem(word: string): string {
  for (const suffix of SUFFIXES) {
    if (!word.endsWith(suffix)) continue;
    if (suffix === 's' && /(ss|us|is)$/.test(word)) continue;
    let base = word.slice(0, -suffix.length);
    const minLength = suffix.startsWith('ment') ? MIN_MENT_STEM_LENGTH : MIN_STEM_LENGTH;
    if (base.length < minLength) continue;
    if (suffix === 'ies' || suffix === 'ied') base += 'y';
    if (UNDOUBLING_SUFFIXES.has(suffix) && base.length > 3 && /([bdfgkmnprt])\1$/.test(base)) {
      base = base.slice(0, -1);
    }
    return base;
  }
  return word;
}

/**
 * Whether two stems name the same word. Equal stems match, and so does a
 * stem that differs only by a final `e` (`cod` from `coding` against `code`,
 * `cach` from `caches` against `cache`). A word whose base ends in `-er`
 * also matches: `filtering` stems to `filter` and `filter` to `filt`, so a
 * stem ending in `er` is stemmed once more before comparing.
 */
function sameStem(a: string, b: string): boolean {
  if (a === b || a + 'e' === b || b + 'e' === a) return true;
  return (a.endsWith('er') && stem(a) === b) || (b.endsWith('er') && stem(b) === a);
}

/** Split lowercase text into its words, skipping stopwords. */
function wordsOf(text: string): string[] {
  return text.split(/[^a-z0-9]+/).filter((word) => word.length > 0 && !STOPWORDS.has(word));
}

/**
 * One searchable field of an entry: the raw lowercase text, for hyphenated
 * tokens matched as a phrase, its words, and their stems. A `prefix` field
 * also lets a token match the start of a word.
 */
interface Field {
  text: string;
  words: string[];
  stems: string[];
  prefix: boolean;
}

/** Build a {@link Field} from zero or more strings. */
function field(parts: (string | undefined)[], prefix = false): Field {
  const text = parts.filter(Boolean).join(' ').toLowerCase();
  const words = wordsOf(text);
  return { text, words, stems: words.map(stem), prefix };
}

/**
 * Whether a context token matches a field. A hyphenated token (`next-js`)
 * must appear as written; any other token matches a word with the same
 * stem, so `monitor` meets `monitoring` but `itor` meets nothing. In a
 * prefix field, a token of {@link MIN_PREFIX_LENGTH} or more characters also
 * matches the start of a word, so `postgres` meets the name `postgresql-mcp`.
 */
function matches(token: string, tokenStem: string, target: Field): boolean {
  if (token.includes('-')) return target.text.includes(token);
  if (target.stems.some((s) => sameStem(s, tokenStem))) return true;
  return (
    target.prefix &&
    token.length >= MIN_PREFIX_LENGTH &&
    target.words.some((w) => w.startsWith(token))
  );
}

/**
 * Score marketplace entries against a free-text context. Higher score means
 * more relevant. Returns at most `limit` entries sorted by score descending.
 * An entry that matches no context token is never returned, featured or not;
 * an entry that matches only some tokens must also reach a quarter of the
 * best entry's score, both counted before the featured boost.
 *
 * Scoring weights (each context token counts at most once per field):
 * - Name word match: +10
 * - Tag or keyword match: +5
 * - Description word match: +3
 * - Category word match: +3
 * - Featured boost: +2, only for an entry that already matched
 *
 * @param entries - Marketplace entries paired with their source marketplace name
 * @param context - Free-text description of the user's need
 * @param limit - Maximum number of recommendations to return
 * @returns Scored recommendations sorted by descending relevance
 */
export function recommend(
  entries: { entry: MarketplaceJsonEntry; marketplace: string }[],
  context: string,
  limit: number
): ScoredRecommendation[] {
  const tokens = uniqueByStem(tokenize(context));
  if (tokens.length === 0) return [];

  const scored = entries
    .map(({ entry, marketplace }) => scoreEntry(entry, marketplace, tokens))
    .filter((s) => s.matchedTokens > 0);
  const best = Math.max(0, ...scored.map((s) => s.relevance));

  return scored
    .filter((s) => s.matchedTokens === tokens.length || s.relevance >= best * RELATIVE_SCORE_FLOOR)
    .map((s) => s.result)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Keep the first of each group of tokens that share a stem, so "review
 * reviews" counts as one word for scoring and for the score floor.
 */
function uniqueByStem(tokens: string[]): string[] {
  const seen = new Set<string>();
  return tokens.filter((token) => {
    const s = token.includes('-') ? token : stem(token);
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}

/**
 * Score a single entry against the tokenized context. Extracted from
 * {@link recommend} to keep the public function under the complexity budget.
 *
 * @returns The scored result, its score before the featured boost, and how
 *   many distinct context tokens matched.
 */
function scoreEntry(
  entry: MarketplaceJsonEntry,
  marketplace: string,
  tokens: string[]
): { result: ScoredRecommendation; relevance: number; matchedTokens: number } {
  const fields: { label: string; weight: number; target: Field }[] = [
    { label: 'name', weight: NAME_MATCH_WEIGHT, target: field([entry.name], true) },
    {
      label: 'tag',
      weight: TAG_MATCH_WEIGHT,
      target: field([...(entry.tags ?? []), ...(entry.keywords ?? [])]),
    },
    { label: 'description', weight: DESCRIPTION_MATCH_WEIGHT, target: field([entry.description]) },
    { label: 'category', weight: CATEGORY_MATCH_WEIGHT, target: field([entry.category]) },
  ];

  let relevance = 0;
  let matchedTokens = 0;
  const reasons: string[] = [];

  for (const token of tokens) {
    const tokenStem = stem(token);
    let matched = false;
    for (const { label, weight, target } of fields) {
      if (!matches(token, tokenStem, target)) continue;
      relevance += weight;
      reasons.push(`${label} matches "${token}"`);
      matched = true;
    }
    if (matched) matchedTokens++;
  }

  const score = matchedTokens > 0 && entry.featured ? relevance + FEATURED_BOOST : relevance;

  return {
    result: {
      entry,
      marketplace,
      score,
      reason: reasons.slice(0, MAX_REASON_FRAGMENTS).join(', '),
    },
    relevance,
    matchedTokens,
  };
}
