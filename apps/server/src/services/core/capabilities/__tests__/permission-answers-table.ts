/**
 * The checked-in form of the permission gate's answers: actions grouped by identical answers, so
 * an action that moves is a two-line diff, and the words for what moved between two of them.
 *
 * @module services/core/capabilities/__tests__/permission-answers-table
 */
import {
  ANSWER_WORDS,
  LAYERS,
  PRESETS,
  TURNS,
  type ActionAnswers,
  type Answer,
  type Layer,
  type Turn,
} from './permission-answers-harness.js';

/** The table's heading, which says how to read it and how to update it. */
const HEADER = `What the permission gate answers for every action. Written by permission-answers.test.ts.
After a change you meant to make, build @dorkos/shared if you changed it, run this from the
repo root, and read the diff:

  pnpm vitest run apps/server/src/services/core/capabilities/__tests__/permission-answers.test.ts --update

These are the permission gate's answers only, for the simplest valid call made inside the server.
An action can still ask or refuse by itself, and some answers depend on what the call would change
or on the web request it came in. Where an answer says an action can wait for a person, when it
does is not covered. Signing in is not covered. tasks.set_mode and tasks.approve are not here:
they are decided inside other schedule calls.

Letters: ${Object.entries(ANSWER_WORDS)
  .map(([letter, words]) => `${letter} = ${words}`)
  .join('; ')}.
Each block of ${PRESETS.length} letters is one place a saved Allow sits: ${LAYERS.join(', ')}.
Inside a block, one letter per preset: ${PRESETS.map((preset) => preset ?? 'none chosen').join(', ')}.
`;

/** How an id with no dot in it is grouped. */
const NO_DOMAIN = '(no domain)';

/** One action's answers as its group's heading lines. */
function patternOf(answers: ActionAnswers): string {
  return TURNS.map(
    (turn) => `  ${turn.padEnd(28)}${LAYERS.map((layer) => answers[turn][layer]).join(' ')}`
  ).join('\n');
}

/**
 * Write the answers as the checked-in table.
 *
 * @param answers - Every action's answers.
 * @returns The table's text.
 */
export function formatAnswers(answers: ReadonlyMap<string, ActionAnswers>): string {
  const groups = new Map<string, Map<string, string[]>>();
  for (const id of [...answers.keys()].sort()) {
    const pattern = patternOf(answers.get(id)!);
    const domains = groups.get(pattern) ?? new Map<string, string[]>();
    groups.set(pattern, domains);
    const dot = id.indexOf('.');
    const domain = dot === -1 ? NO_DOMAIN : id.slice(0, dot);
    domains.set(domain, [...(domains.get(domain) ?? []), id.slice(dot + 1)]);
  }
  const blocks = [...groups].sort(([a], [b]) => (a < b ? -1 : 1));
  return [
    HEADER,
    ...blocks.map(
      ([pattern, domains]) =>
        `== Answers\n${pattern}\n${[...domains]
          .map(([domain, names]) => `${domain}: ${names.join(', ')}`)
          .join('\n')}\n`
    ),
  ].join('\n');
}

/**
 * Read a table back.
 *
 * @param text - What {@link formatAnswers} wrote.
 * @returns Every action's answers.
 */
export function parseAnswers(text: string): Map<string, ActionAnswers> {
  const answers = new Map<string, ActionAnswers>();
  for (const block of text.split('== Answers\n').slice(1)) {
    const lines = block.trimEnd().split('\n');
    const rows = {} as ActionAnswers;
    TURNS.forEach((turn, i) => {
      const cells = lines[i]!.trim().slice(28).split(' ');
      rows[turn] = Object.fromEntries(LAYERS.map((layer, j) => [layer, cells[j]!])) as Record<
        Layer,
        string
      >;
    });
    for (const line of lines.slice(TURNS.length)) {
      const [domain, names] = line.split(': ') as [string, string];
      for (const name of names.split(', ')) {
        answers.set(domain === NO_DOMAIN ? name : `${domain}.${name}`, rows);
      }
    }
  }
  return answers;
}

/** A list in words, or `every <what>` when it holds them all. */
const listed = (items: readonly string[], all: number, what: string) =>
  items.length === all ? `every ${what}` : items.join(' + ');

/** What moved for one action: one line per old answer, new answer and set of cases. */
function movesOf(id: string, before: ActionAnswers, after: ActionAnswers): string[] {
  // Presets first, then the layers that share them, then the turns that share both.
  const byCase = new Map<string, Turn[]>();
  for (const turn of TURNS) {
    const byPresets = new Map<string, Layer[]>();
    for (const layer of LAYERS) {
      const presets = new Map<string, string[]>();
      PRESETS.forEach((preset, i) => {
        const [was, is] = [before[turn][layer][i], after[turn][layer][i]] as [Answer, Answer];
        if (was === is) return;
        const change = `${ANSWER_WORDS[was]} -> ${ANSWER_WORDS[is]}`;
        presets.set(change, [...(presets.get(change) ?? []), preset ?? 'none chosen']);
      });
      for (const [change, names] of presets) {
        const key = `${change} | preset: ${listed(names, PRESETS.length, 'preset')}`;
        byPresets.set(key, [...(byPresets.get(key) ?? []), layer]);
      }
    }
    for (const [key, layers] of byPresets) {
      const full = `${key} | saved Allow: ${listed(layers, LAYERS.length, 'place, and none')}`;
      byCase.set(full, [...(byCase.get(full) ?? []), turn]);
    }
  }
  return [...byCase].map(
    ([key, turns]) => `${id}: ${key} | turn: ${listed(turns, TURNS.length, 'turn')}`
  );
}

/**
 * Say what moved between two sets of answers, old answer to new answer, action by action.
 *
 * @param before - The checked-in answers.
 * @param after - The answers now.
 * @returns One line per action and change; empty when nothing moved.
 */
export function describeMoves(
  before: ReadonlyMap<string, ActionAnswers>,
  after: ReadonlyMap<string, ActionAnswers>
): string[] {
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  return ids.flatMap((id) => {
    const [was, is] = [before.get(id), after.get(id)];
    if (!was) return [`${id}: a new action`];
    if (!is) return [`${id}: no longer an action`];
    return movesOf(id, was, is);
  });
}
