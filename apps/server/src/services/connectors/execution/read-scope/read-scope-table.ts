/**
 * Which connector reads can prove the one place inside an account their text came from (spec
 * `fewer-asks` §7.2, Security's Must 1): a table, operation by operation, of the scope each read
 * proves, where it reads the place from, and who can write the text it returns. A read that is not
 * on this table proves no place, so an entry narrowed to a place never matches it and the read
 * marks. Scope alone is never enough: an operation is listed only when the text it returns is
 * written in that one place.
 *
 * ## Linear: one team
 *
 * Text in a team's issues, comments and cycles is written by the workspace's members, the team's
 * guests and the intake apps that file into it (the trust form says so). A read proves its team
 * from the team id it names, or, for one issue, comment or project, from that item's team read
 * from the app as the same agent in the same call. A project counts only when it belongs to
 * exactly one team. Searches, lists across teams and the raw GraphQL query name no team.
 *
 * ## GitHub: one repo
 *
 * Only text the repo itself holds counts: file contents, commits, branches, tags and refs on the
 * repo's own branches, and its own settings. Those are written or merged in by people who can push
 * or manage the repo; a merged commit's message or file can still hold words an outside contributor
 * wrote, which the people who merged it accepted. Issues, pull requests and their files,
 * comments, reviews and discussions are written by anyone who can open one (on a public repo,
 * anyone at all; on a private one, apps such as dependency bots quote outside text there too), so
 * they are not listed and always mark. Releases are left out: their notes can list titles outside
 * contributors wrote.
 *
 * A ref under `pull/` names a pull request's files, so no read naming one counts, on any repo. A
 * public repo also shares its objects with every fork, so a commit id can reach a stranger's fork
 * through the repo's own address: there a listed read counts only when every ref it names is a
 * branch or tag name. A `path` or `dir` must be a plain path inside the repo. Every listed read
 * names only the arguments listed for it; one with any other argument proves nothing, since an
 * unknown argument could pick a ref.
 *
 * ## Slack: one channel
 *
 * A channel's history, threads, pins and bookmarks are written by its members, which can include
 * Slack Connect and external guests (the trust form says so). A read proves its channel from the
 * channel id it names. Searches and conversation lists name no channel.
 *
 * @module services/connectors/execution/read-scope/read-scope-table
 */

/** A read that proves a Linear team. */
type TeamRule =
  /** The team id is the named argument. */
  | { readonly kind: 'team'; readonly from: 'team-arg'; readonly arg: string }
  /** The named argument is an issue, comment or project, whose team is read from the app now. */
  | { readonly kind: 'team'; readonly from: 'issue' | 'comment' | 'project'; readonly arg: string };

/** A read that proves a GitHub repo, from its `owner` and `repo` arguments. */
interface RepoRule {
  readonly kind: 'repo';
  /** Every argument the read may name; any other one proves nothing. */
  readonly args: readonly string[];
  /** The arguments that name a ref, held to a branch or tag name on a public repo. */
  readonly refs: readonly string[];
}

/** A read that proves a Slack channel, from its `channel` or `channel_id` argument. */
interface ChannelRule {
  readonly kind: 'channel';
}

/** How one read proves its place. */
export type ReadScopeRule = TeamRule | RepoRule | ChannelRule;

/** Paging and size arguments every listed GitHub read may name. */
const PAGING = ['per_page', 'page'] as const;

/** A GitHub read of the repo's own content, with the arguments it may name. */
function repoRead(args: readonly string[], refs: readonly string[] = []): RepoRule {
  return { kind: 'repo', args: ['owner', 'repo', ...args, ...refs], refs };
}

/** Slack's single-channel reads; each names its channel by id. */
const CHANNEL: ChannelRule = { kind: 'channel' };

/** The table, by app, then by exact operation name. */
const READ_SCOPE_RULES: Readonly<Record<string, Readonly<Record<string, ReadScopeRule>>>> = {
  linear: {
    LINEAR_LIST_ISSUES_BY_TEAM_ID: { kind: 'team', from: 'team-arg', arg: 'team_id' },
    LINEAR_GET_CYCLES_BY_TEAM_ID: { kind: 'team', from: 'team-arg', arg: 'team_id' },
    LINEAR_GET_LINEAR_ISSUE: { kind: 'team', from: 'issue', arg: 'issue_id' },
    LINEAR_GET_COMMENT: { kind: 'team', from: 'comment', arg: 'id' },
    LINEAR_GET_LINEAR_PROJECT: { kind: 'team', from: 'project', arg: 'project_id' },
  },
  github: {
    GITHUB_GET_A_REPOSITORY: repoRead([]),
    GITHUB_GET_REPOSITORY_CONTENT: repoRead(['path'], ['ref']),
    GITHUB_GET_RAW_REPOSITORY_CONTENT: repoRead(['path'], ['ref']),
    GITHUB_GET_A_REPOSITORY_README: repoRead([], ['ref']),
    GITHUB_GET_A_REPOSITORY_README_FOR_A_DIRECTORY: repoRead(['dir'], ['ref']),
    GITHUB_LIST_COMMITS: repoRead(
      ['path', 'author', 'committer', 'since', 'until', ...PAGING],
      ['sha']
    ),
    GITHUB_GET_A_COMMIT: repoRead(PAGING, ['ref']),
    GITHUB_LIST_BRANCHES: repoRead(['protected', ...PAGING]),
    GITHUB_GET_A_BRANCH: repoRead([], ['branch']),
    GITHUB_LIST_REPOSITORY_TAGS: repoRead(PAGING),
    GITHUB_GET_A_REFERENCE: repoRead([], ['ref']),
    GITHUB_LIST_MATCHING_REFERENCES: repoRead([], ['ref']),
    GITHUB_GET_A_TREE: repoRead(['recursive'], ['tree_sha']),
    // Named by object id only, so these count on a private repo alone.
    GITHUB_GET_A_BLOB: repoRead([], ['file_sha']),
    GITHUB_GET_COMMIT_OBJECT: repoRead([], ['commit_sha']),
  },
  slack: {
    SLACK_FETCH_CONVERSATION_HISTORY: CHANNEL,
    SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION: CHANNEL,
    SLACK_RETRIEVE_CONVERSATION_INFORMATION: CHANNEL,
    SLACK_LIST_PINNED_ITEMS: CHANNEL,
    SLACK_LIST_CHANNEL_BOOKMARKS: CHANNEL,
  },
};

/**
 * How one read proves its place, or `undefined` when it proves none (not on the table).
 *
 * @param toolkit - The read's app, as the operation records it.
 * @param slug - The read's exact operation name.
 */
export function readScopeRule(toolkit: string, slug: string): ReadScopeRule | undefined {
  const app = READ_SCOPE_RULES[toolkit.toLowerCase()];
  return app && Object.hasOwn(app, slug) ? app[slug] : undefined;
}
