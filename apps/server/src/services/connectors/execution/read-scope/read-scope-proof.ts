/**
 * Proves the one place inside an account a connector read came from (spec `fewer-asks` §7.2,
 * Security's Musts 1-3), so a trusted source narrowed to that place can match it. Run by the
 * connector read itself, in the same call, right after the read: `connectors.execute_read` hands
 * the place it proves to the turn's mark as the source's `scope`, and nothing else sets one.
 *
 * The place comes from what the read asked for: its operation, by {@link readScopeRule}, and its
 * arguments as DorkOS checked them. Where the arguments name an item rather than the place (a
 * Linear issue, comment or project), or where trust needs a fact about the place (whether a GitHub
 * repo is public), that is read from the app now, through the broker, as the same agent with the
 * same principal. Nothing is kept between calls, so an issue that moved teams proves its new team,
 * never its old one. The text the read returned is never looked at.
 *
 * Unknown proves nothing. No place is proved, so the read marks, when:
 *
 * - no trusted entry narrows this connection (no read is spent then);
 * - the read can't be prepared again as the same agent, or names another connection;
 * - its operation is not on the table, or an argument the rule needs is missing or not one plain
 *   value of the right shape;
 * - an item's place can't be read, or the answer names no place or more than one;
 * - a GitHub repo's visibility or name can't be read, or the answer names another repo;
 * - on a public GitHub repo, a ref is a commit id or a pull request ref, or the read names an
 *   argument its rule does not list;
 * - a Slack read names its channel twice, differently;
 * - anything throws.
 *
 * The extra reads never mark a turn and never reach the model (`readOne`).
 *
 * @module services/connectors/execution/read-scope/read-scope-proof
 */
import type { ConnectorReadScope } from '@dorkos/shared/computer-records';
import type { ConnectorExecutionTarget } from '@dorkos/shared/connector-schemas';
import { connectionScopeValue } from '@dorkos/shared/permissions';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import {
  commentIssue,
  field,
  issueTeam,
  oneId,
  readOne,
  type AllowancePreflightDeps,
  type ReadOne,
} from '../../access/allowance-preflight.js';
import { readScopeRule, type ReadScopeRule } from './read-scope-table.js';

/** GitHub's read of one repo, for its visibility and its own name. */
const READ_REPO = 'GITHUB_GET_A_REPOSITORY';

/** Linear's read of one project, for its teams. */
const READ_PROJECT = 'LINEAR_GET_LINEAR_PROJECT';

/** What the proof reads through: the same authorization, broker and database the read used. */
export type ReadScopeDeps = Pick<AllowancePreflightDeps, 'authorization' | 'broker' | 'db'> & {
  /**
   * Whether any trusted entry narrows this connection now (`connectionIsNarrowed` at boot). No
   * read is spent proving a place no entry could match.
   */
  readonly narrowed: (connectionId: string) => boolean;
};

/** One read the proof is asked about. */
interface ReadScopeQuestion {
  /** The read's target, as its surface parsed it. */
  readonly target: ConnectorExecutionTarget;
  /** The turn's verified principal. */
  readonly principal: ServerPrincipalProof;
  /** The agent a program or person named, when one did. */
  readonly requestedAgentId?: string;
  /** The connection the read's preflight verified. */
  readonly connectionId: string;
}

/** Proves one read's place, or answers `undefined`. Never throws. */
export type ReadScopeProver = (
  question: ReadScopeQuestion
) => Promise<ConnectorReadScope | undefined>;

/**
 * The prover the connector read is wired with at startup.
 *
 * @param deps - The authorization, broker and database the read itself uses.
 */
export function readScopeProver(deps: ReadScopeDeps): ReadScopeProver {
  return async ({ target, principal, requestedAgentId, connectionId }) => {
    try {
      if (!deps.narrowed(connectionId)) return undefined;
      const agent = requestedAgentId ? { requestedAgentId } : {};
      const read = await deps.authorization.prepare({
        capabilityId: 'connectors.execute_read',
        target,
        principal,
        ...agent,
      });
      if (read.authorityBinding.approvalScope.connectionId !== connectionId) return undefined;
      const rule = readScopeRule(read.operation.toolkit, read.operation.operationSlug);
      if (!rule) return undefined;
      const readNow: ReadOne = (slug, args) =>
        readOne(deps, read, principal, requestedAgentId, slug, args);
      return await scopeOf(rule, read.arguments, readNow);
    } catch {
      return undefined;
    }
  };
}

/** The place one rule proves from a read's arguments, reading from the app where the rule says. */
async function scopeOf(
  rule: ReadScopeRule,
  args: Record<string, unknown>,
  read: ReadOne
): Promise<ConnectorReadScope | undefined> {
  switch (rule.kind) {
    case 'team':
      return scoped('team', await teamOf(rule, args, read));
    case 'repo':
      return repoScope(rule, args, read);
    case 'channel': {
      const named = [args.channel, args.channel_id].filter((value) => value !== undefined);
      if (named.length === 0 || named.some((value) => value !== named[0])) return undefined;
      return scoped('channel', named[0]);
    }
  }
}

/** A scope of one kind, when the value is one of that kind. */
function scoped(kind: ConnectorReadScope['kind'], raw: unknown): ConnectorReadScope | undefined {
  const value = connectionScopeValue(kind, raw);
  return value === undefined ? undefined : { kind, value };
}

/** The Linear team a read names or belongs to, read from the app now where it must be. */
async function teamOf(
  rule: Extract<ReadScopeRule, { kind: 'team' }>,
  args: Record<string, unknown>,
  read: ReadOne
): Promise<string | undefined> {
  const id = oneId(args[rule.arg]);
  if (!id) return undefined;
  switch (rule.from) {
    case 'team-arg':
      return id;
    case 'issue':
      return issueTeam(read, id);
    case 'comment': {
      const issueId = await commentIssue(read, id);
      return issueId ? issueTeam(read, issueId) : undefined;
    }
    case 'project':
      return projectTeam(read, id);
  }
}

/** A project's one team, read from the app now; a project in more than one team has none. */
async function projectTeam(read: ReadOne, projectId: string): Promise<string | undefined> {
  const answer = await read(READ_PROJECT, { project_id: projectId });
  const project = field(answer, 'project') ?? answer;
  const teams = field(project, 'teams');
  const list = Array.isArray(teams) ? teams : field(teams, 'nodes');
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return oneId(field(list[0], 'id'));
}

/** A commit id, short or full: it can name an object in any fork of a public repo. */
const COMMIT_ID = /^[0-9a-f]{4,64}$/i;

/** The characters a branch or tag name is held to here. */
const REF_NAME = /^[\w./-]{1,255}$/;

/** Whether a ref names a branch or tag of the repo itself: not a commit id, not a pull request. */
function ownRefName(value: unknown): boolean {
  if (typeof value !== 'string' || !REF_NAME.test(value) || COMMIT_ID.test(value)) return false;
  const pieces = value.split('/');
  return !pieces.includes('pull') && !pieces.includes('..') && !pieces.includes('');
}

/** Whether a ref names a pull request's head or merge, on any repo. */
function pullRef(value: unknown): boolean {
  return typeof value === 'string' && value.split('/').includes('pull');
}

/** The arguments that name a file or folder inside the repo. */
const PLACE_ARGS = ['path', 'dir'] as const;

/** A path inside the repo: plain segments only, no `..`, no query, fragment or escape. */
const IN_REPO_PATH = /^[\w.\- /]{0,1024}$/;

/** Whether a path argument stays a plain path inside the repo it names. */
function inRepoPath(value: unknown): boolean {
  if (typeof value !== 'string' || !IN_REPO_PATH.test(value) || value.startsWith('/')) return false;
  return !value.split('/').includes('..');
}

/** A repo read's place, with the visibility rules a public repo adds. */
async function repoScope(
  rule: Extract<ReadScopeRule, { kind: 'repo' }>,
  args: Record<string, unknown>,
  read: ReadOne
): Promise<ConnectorReadScope | undefined> {
  if (Object.keys(args).some((key) => !rule.args.includes(key))) return undefined;
  // A path that could leave the repo it names, or a pull request's ref, proves no place.
  if (PLACE_ARGS.some((key) => key in args && !inRepoPath(args[key]))) return undefined;
  if (rule.refs.some((key) => key in args && pullRef(args[key]))) return undefined;
  const owner = oneId(args.owner);
  const name = oneId(args.repo);
  const repo = owner && name ? connectionScopeValue('repo', `${owner}/${name}`) : undefined;
  if (!repo) return undefined;
  const facts = repoFacts(await read(READ_REPO, { owner, repo: name }));
  // A renamed repo answers under its new name: the place proved is the one the app names.
  if (!facts || facts.fullName !== repo) return undefined;
  // A read named by object id alone (a blob) names a commit id, so it proves nothing here.
  if (!facts.private && rule.refs.some((key) => key in args && !ownRefName(args[key]))) {
    return undefined;
  }
  return { kind: 'repo', value: repo };
}

/**
 * A repo's own name and whether it is private, from GitHub's answer, or `undefined` when it
 * doesn't say. The answer can come wrapped once or twice; only a plain `private: true` or
 * `private: false` is believed, and "internal" counts as not private.
 */
function repoFacts(answer: unknown): { fullName: string; private: boolean } | undefined {
  let repo = answer;
  for (let depth = 0; depth < 3 && field(repo, 'full_name') === undefined; depth += 1) {
    repo = field(repo, 'data') ?? field(repo, 'details') ?? field(repo, 'response_data');
  }
  const fullName = field(repo, 'full_name');
  const isPrivate = field(repo, 'private');
  if (typeof fullName !== 'string' || typeof isPrivate !== 'boolean') return undefined;
  const visibility = field(repo, 'visibility');
  return {
    fullName: fullName.toLowerCase(),
    private: isPrivate && (visibility === undefined || visibility === 'private'),
  };
}
