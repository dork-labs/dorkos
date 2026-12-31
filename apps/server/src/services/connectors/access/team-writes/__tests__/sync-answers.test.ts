/**
 * What one Linear answer says about where an issue or comment, or a team's newest issues, are
 * synced. Every id, service entry and message here is made up, in the shapes Linear's published
 * schema gives them.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { syncAnswerOf, syncResultOf } from '../sync-answers.js';

const ISSUE = '11111111-1111-4111-8111-111111111111';
const NOTE = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const TEAM = '44444444-4444-4444-8444-444444444444';

/** The provider's wrapper around Linear's own answer. */
const wrapped = (data: unknown, errors: unknown = null) => ({
  composio_execution_message: null,
  data,
  errors,
  extensions: null,
});
const issue = (over: object = {}) => ({ id: ISSUE, identifier: 'GAR-12', syncedWith: [], ...over });
const note = (over: object = {}) => ({
  id: NOTE,
  syncedWith: [],
  externalThread: null,
  issue: issue(),
  ...over,
});
const askIssue = (answer: unknown, id = ISSUE) => syncAnswerOf(answer, { kind: 'issue', id });
const askNote = (over: object) =>
  syncAnswerOf(wrapped({ comment: note(over) }), { kind: 'comment', id: NOTE });

const team = (nodes: unknown, over: object = {}) => ({
  team: { id: TEAM, key: 'GAR', issues: { nodes }, ...over },
});
const askTeam = (answer: unknown, id = TEAM) => syncAnswerOf(answer, { kind: 'team', id });

const cantTell = (code: string) => ({ state: 'cant-tell', code });
const without = (thing: object, key: string) =>
  Object.fromEntries(Object.entries(thing).filter(([name]) => name !== key));

describe('an issue’s answer', () => {
  it.each([ISSUE, ISSUE.toUpperCase(), 'GAR-12'])('is not synced when asked as %s', (id) => {
    expect(askIssue(wrapped({ issue: issue() }), id)).toEqual({
      state: 'not-synced',
      list: 'empty',
    });
    expect(askIssue({ issue: issue({ syncedWith: null }) }, id)).toEqual({
      state: 'not-synced',
      list: 'null',
    });
  });

  it.each([
    ['github', { service: 'github', metadata: { owner: 'aurora', repo: 'garden', number: 7 } }],
    ['jira', { service: 'jira', metadata: { issueKey: 'PEAR-3' } }],
    ['slack', { service: 'slack', metadata: { channelName: 'garden' } }],
    ['unknown', { service: 'Some long text a service would never be called' }],
    ['unknown', null],
  ])('is synced for any entry (%s)', (service, entry) => {
    const answer = wrapped({ issue: issue({ syncedWith: [entry] }) });
    expect(askIssue(answer)).toEqual({ state: 'synced', service });
  });

  const failure = (extensions?: object) => [{ message: 'zephyr-marmalade', extensions }];
  it.each<[string, unknown, string]>([
    ['no answer', undefined, 'NOT_FOUND'],
    ['no issue', wrapped({ issue: null }), 'NOT_FOUND'],
    ['an issue with no id', { issue: { syncedWith: [] } }, 'NOT_FOUND'],
    ['another issue', { issue: issue({ id: OTHER, identifier: 'GAR-13' }) }, 'WRONG_ID'],
    ['no field', wrapped({ issue: without(issue(), 'syncedWith') }), 'MISSING_FIELD'],
    ['a field that is no list', { issue: issue({ syncedWith: 'none' }) }, 'UNREADABLE_FIELD'],
    [
      'an error beside the issue',
      wrapped({ issue: issue() }, failure({ code: 'RATELIMITED' })),
      'RATELIMITED',
    ],
    ['an error with no code', wrapped({ issue: issue() }, failure()), 'GRAPHQL_ERROR'],
    [
      'an error whose code is text',
      wrapped({ issue: issue() }, failure({ code: 'zephyr-marmalade' })),
      'GRAPHQL_ERROR',
    ],
    ['errors that are no list', wrapped({ issue: issue() }, 'zephyr-marmalade'), 'GRAPHQL_ERROR'],
    ['an error one wrapper in', { data: wrapped({ issue: issue() }, failure()) }, 'GRAPHQL_ERROR'],
    ['a refused call', { successful: false, data: { issue: issue() } }, 'GRAPHQL_ERROR'],
    ['two issues', { issue: issue(), data: { issue: issue() } }, 'UNREADABLE_ANSWER'],
  ])('can’t tell from %s', (_what, answer, code) => {
    expect(askIssue(answer, 'GAR-12')).toEqual(cantTell(code));
  });
});

describe('a team’s answer', () => {
  it.each([TEAM, 'gar'])('is not synced when none of its issues is, asked as %s', (id) => {
    const clean = [issue(), issue({ id: OTHER })];
    expect(askTeam(wrapped(team(clean)), id)).toEqual({ state: 'not-synced', list: 'empty' });
    expect(askTeam(wrapped(team([])), id)).toEqual({ state: 'not-synced', list: 'empty' });
  });

  it.each<[string, unknown, object]>([
    [
      'one synced issue among others',
      team([issue(), issue({ syncedWith: [{ service: 'github' }] }), issue()]),
      { state: 'synced', service: 'github' },
    ],
    [
      'one unread issue',
      team([issue(), without(issue(), 'syncedWith')]),
      cantTell('MISSING_FIELD'),
    ],
    ['an issue that isn’t there', team([issue(), null]), cantTell('NOT_FOUND')],
    ['no team', { team: null }, cantTell('NOT_FOUND')],
    ['another team', team([], { id: OTHER, key: 'PEA' }), cantTell('WRONG_ID')],
    ['no issue list', { team: { id: TEAM, key: 'GAR' } }, cantTell('MISSING_FIELD')],
    ['an unread issue list', team(null), cantTell('UNREADABLE_FIELD')],
  ])('follows %s', (_what, answer, expected) => {
    expect(askTeam(wrapped(answer))).toEqual(expected);
  });

  it('can’t tell from an error beside a clean list', () => {
    expect(askTeam(wrapped(team([]), [{ message: 'zephyr-marmalade' }]))).toEqual(
      cantTell('GRAPHQL_ERROR')
    );
  });
});

describe('a comment’s answer', () => {
  it('is not synced only when the comment, its thread and its issue all say so', () => {
    expect(askNote({})).toEqual({ state: 'not-synced', list: 'empty' });
    expect(askNote({ syncedWith: null })).toEqual({ state: 'not-synced', list: 'mixed' });
  });

  it.each<[string, object, object]>([
    [
      'its own entry',
      { syncedWith: [{ service: 'slack' }] },
      { state: 'synced', service: 'slack' },
    ],
    ['its thread', { externalThread: { subType: 'jira' } }, { state: 'synced', service: 'jira' }],
    ['an unnamed thread', { externalThread: {} }, { state: 'synced', service: 'unknown' }],
    [
      'its issue’s entry',
      { issue: issue({ syncedWith: [{ service: 'github' }] }) },
      { state: 'synced', service: 'github' },
    ],
    ['an unread thread', { externalThread: undefined }, cantTell('MISSING_FIELD')],
    ['another comment', { id: OTHER }, cantTell('WRONG_ID')],
    ['no issue', { issue: null }, cantTell('NOT_FOUND')],
    ['an unread issue', { issue: without(issue(), 'syncedWith') }, cantTell('MISSING_FIELD')],
  ])('follows %s', (_what, over, expected) => {
    expect(askNote(over)).toEqual(expected);
  });
});

describe('a result to save', () => {
  const PULL = 'https://github.com/aurora/garden/pull/7';
  const linked = (sourceType: unknown, url: unknown) => ({ nodes: [{ sourceType, url }] });
  const resultOf = (over: object) =>
    syncResultOf(wrapped({ issue: issue({ team: { id: TEAM }, ...over }) }), {
      kind: 'issue',
      id: 'GAR-12',
    });
  const clean = { state: 'not-synced', list: 'empty' };

  it.each<[string, boolean, unknown]>([
    ['a pull request', true, linked('github', PULL)],
    [
      'a pull request after other links',
      true,
      { nodes: [null, { sourceType: 'slack', url: PULL }, { sourceType: 'github', url: PULL }] },
    ],
    ['an issue', false, linked('github', 'https://github.com/aurora/garden/issues/7')],
    ['a commit in a pull request', false, linked('github', `${PULL}/commits/abc`)],
    ['a host that ends alike', false, linked('github', PULL.replace('github', 'notgithub'))],
    ['a host that starts alike', false, linked('github', PULL.replace('.com', '.com.example.com'))],
    [
      'a host behind a user name',
      false,
      linked('github', PULL.replace('.com', '.com@example.com')),
    ],
    ['another source', false, linked('jira', PULL)],
    ['no source', false, linked(undefined, PULL)],
    ['no readable url', false, linked('github', 'pull/7')],
    ['nothing', false, { nodes: [] }],
  ])('reads a link to %s as a pull request: %s', (_what, pullRequestLinked, attachments) => {
    expect(resultOf({ attachments })).toEqual({
      answer: clean,
      id: ISSUE,
      teamId: TEAM,
      pullRequestLinked,
    });
  });

  it.each<[string, object, object]>([
    ['no attachments field', {}, cantTell('MISSING_FIELD')],
    ['unread attachments', { attachments: null }, cantTell('UNREADABLE_FIELD')],
    ['no id of Linear’s own', { attachments: { nodes: [] }, id: 'GAR' }, cantTell('UNREADABLE_ID')],
    ['no team', { attachments: { nodes: [] }, team: null }, cantTell('UNREADABLE_ID')],
    [
      'an entry, whatever else is missing',
      { syncedWith: [{ service: 'jira' }] },
      { state: 'synced', service: 'jira' },
    ],
  ])('is never clean with %s', (_what, over, answer) => {
    expect(resultOf(over)).toMatchObject({ answer, pullRequestLinked: false });
  });

  it('names a team asked for by its key with Linear’s own id', () => {
    const upper = team([issue()], { id: TEAM.toUpperCase() });
    expect(syncResultOf(wrapped(upper), { kind: 'team', id: 'gar' })).toEqual({
      answer: clean,
      id: TEAM,
      teamId: undefined,
      pullRequestLinked: false,
    });
  });
});
