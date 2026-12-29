/**
 * Whether the pull requests on a list are open, merged or closed (DOR-5458), for the person
 * looking at it. Asks GitHub as little as it can, and never fails: a state it can't tell is left
 * out, and the row looks as it does without one.
 *
 * - **Only pull requests the work graph already holds**, so this can't look up one a caller names.
 * - **Few calls.** Up to {@link SINGLE_READS} unknown in a repository are read one by one. More
 *   than that, and one list read of its newest 100 comes first, at most every ten minutes.
 * - **Kept in memory only**, by owner: a merged one until restart, since it can't change; an open
 *   or closed one for two minutes; a failed read for five. "Nobody has access" is never kept.
 * - **{@link CALLS_PER_HOUR} calls an hour** for the whole server, and ten seconds a look.
 *
 * Why the core: only the core holds the agents' grants the read is checked against (AGENTS.md,
 * "Where the system is going", rule 1).
 *
 * @module services/connectors/pull-request-states/pull-request-states
 */
import { entityRef } from '@dorkos/shared/entity-ref';
import type { PullRequestState, PullRequestStateItem } from '@dorkos/shared/pull-request-states';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import { ownerColumns } from '../access/access-writes.js';
import { statesIn } from './github-answer.js';
import {
  ownerGithubReads,
  type GithubRead,
  type OwnerGithubReadDeps,
  type OwnerGithubReads,
} from './owner-github-reads.js';

/** The most single reads one look makes, and the most unknown in a repository before a list read. */
const SINGLE_READS = 10;

/** The most repositories one look asks about. */
const REPOS_PER_LOOK = 3;

/** The most calls to GitHub in a rolling hour, for the whole server. */
const CALLS_PER_HOUR = 60;

/** The most states kept. */
const MAX_KEPT = 2_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LIST_EVERY_MS = 10 * MINUTE_MS;
const FAILURE_KEPT_MS = 5 * MINUTE_MS;
const LOOK_TIMEOUT_MS = 10_000;

/** How long each state is kept: a merge can't be undone. */
const KEPT_MS: Record<PullRequestState, number> = {
  merged: Number.POSITIVE_INFINITY,
  open: 2 * MINUTE_MS,
  closed: 2 * MINUTE_MS,
};

/** What the reader needs besides the read path. */
export interface PullRequestStateDeps extends OwnerGithubReadDeps {
  /** Every agent here, by id; the authorization checks whose each is. */
  agentIds(): readonly string[];
  /** The agent a chat belongs to, when it has one. */
  agentOfChat(chatId: string): Promise<string | undefined>;
  /** Whether the work graph links anything to this pull request. */
  isLinked(ref: string): boolean;
}

/** What the list is about: only a hint for whose access to try first. */
export interface PullRequestListSubject {
  readonly agentId?: string | undefined;
  readonly chatId?: string | undefined;
}

/** One pull request to look up. */
interface Asked {
  readonly ref: string;
  /** `owner/repo`, lower case. */
  readonly repo: string;
  readonly number: number;
}

/** One owner's look at a list. */
interface Look {
  readonly owner: ConnectorOwnerAuthority;
  readonly reads: OwnerGithubReads;
  singlesLeft: number;
}

/** Reads and remembers pull requests' states. One per server, so its limits cover every window. */
export class PullRequestStateReader {
  private readonly kept = new Map<string, { state: PullRequestState | null; until: number }>();
  private readonly looking = new Map<string, Promise<void>>();
  private readonly listedAt = new Map<string, number>();
  private calls: number[] = [];

  /**
   * Build the reader.
   *
   * @param deps - The read path, the agents and the work graph's check.
   * @param now - The clock.
   */
  constructor(
    private readonly deps: PullRequestStateDeps,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The states of these pull requests, leaving out each it can't tell.
   *
   * @param owner - The owner the account-decision bar resolved.
   * @param refs - The pull requests, each `owner/repo#number`; anything else is dropped.
   * @param about - The agent or chat the list is about.
   */
  async read(
    owner: ConnectorOwnerAuthority,
    refs: readonly string[],
    about: PullRequestListSubject = {}
  ): Promise<PullRequestStateItem[]> {
    const asked = this.linked(refs);
    if (asked.some((pr) => !this.fresh(owner, pr.ref))) {
      const agentIds = await this.agentsToTry(about);
      // Nothing waits between here and `looking.set`, so two windows never ask twice.
      const unknown = asked.filter((pr) => !this.fresh(owner, pr.ref));
      const mine = unknown.filter((pr) => !this.looking.has(keyOf(owner, pr.ref)));
      const others = unknown.flatMap((pr) => this.looking.get(keyOf(owner, pr.ref)) ?? []);
      await Promise.all([...new Set(others), this.lookUp(owner, mine, agentIds)]);
    }
    return asked.flatMap(({ ref }) => {
      const state = this.fresh(owner, ref)?.state;
      return state ? [{ ref, state }] : [];
    });
  }

  /** Each ref once, in its one spelling, with a repository, and in the work graph. */
  private linked(refs: readonly string[]): Asked[] {
    const asked = new Map<string, Asked>();
    for (const text of refs) {
      const parsed = entityRef('pr', text);
      if (!parsed.ok) continue;
      const ref = parsed.value.id;
      const hash = ref.indexOf('#');
      if (hash <= 0 || asked.has(ref) || !this.deps.isLinked(ref)) continue;
      asked.set(ref, { ref, repo: ref.slice(0, hash), number: Number(ref.slice(hash + 1)) });
    }
    return [...asked.values()];
  }

  /** The list's own agent first, then every other in a fixed order. */
  private async agentsToTry({ agentId, chatId }: PullRequestListSubject): Promise<string[]> {
    // Only a hint, so a chat whose agent can't be read costs nothing but the order.
    const ofChat = chatId ? await this.deps.agentOfChat(chatId).catch(() => undefined) : undefined;
    const first = agentId ?? ofChat;
    const all = [...this.deps.agentIds()].sort();
    return first === undefined ? all : [first, ...all.filter((id) => id !== first)];
  }

  private lookUp(
    owner: ConnectorOwnerAuthority,
    asked: readonly Asked[],
    agentIds: readonly string[]
  ): Promise<void> {
    if (asked.length === 0) return Promise.resolve();
    const keys = asked.map((pr) => keyOf(owner, pr.ref));
    const work = this.askGithub(owner, asked, agentIds).finally(() => {
      for (const key of keys) this.looking.delete(key);
    });
    for (const key of keys) this.looking.set(key, work);
    return work;
  }

  private async askGithub(
    owner: ConnectorOwnerAuthority,
    asked: readonly Asked[],
    agentIds: readonly string[]
  ): Promise<void> {
    const reads = ownerGithubReads(this.deps, owner, agentIds, {
      spend: () => this.spend(),
      signal: AbortSignal.timeout(LOOK_TIMEOUT_MS),
    });
    if (reads.accounts.length === 0) return;
    const look: Look = { owner, reads, singlesLeft: SINGLE_READS };
    const byRepo = new Map<string, Asked[]>();
    for (const pr of asked) byRepo.set(pr.repo, [...(byRepo.get(pr.repo) ?? []), pr]);
    for (const [repo, prs] of [...byRepo].slice(0, REPOS_PER_LOOK)) {
      await this.lookUpRepo(look, repo, prs);
    }
  }

  /** One repository: a list read when many are unknown, then single reads for what is left. */
  private async lookUpRepo(look: Look, repo: string, prs: readonly Asked[]): Promise<void> {
    let account = prs.length > SINGLE_READS ? await this.readList(look, repo, prs) : undefined;
    let left = prs.filter((pr) => !this.fresh(look.owner, pr.ref));
    if (account === undefined && left[0]) {
      // The first one finds the account that can see this repository; the rest go straight there.
      account = await this.readOne(look, left[0], look.reads.accounts);
      left = left.slice(1);
    }
    const through = account ?? look.reads.accounts[0]!;
    await Promise.all(left.map((pr) => this.readOne(look, pr, [through])));
  }

  /** The repository's newest pull requests in one read; answers the account that could see it. */
  private async readList(
    look: Look,
    repo: string,
    prs: readonly Asked[]
  ): Promise<string | undefined> {
    const key = keyOf(look.owner, repo);
    if (this.now() - (this.listedAt.get(key) ?? Number.NEGATIVE_INFINITY) < LIST_EVERY_MS) {
      return undefined;
    }
    const args = {
      ...repoArguments(repo),
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: 100,
    };
    for (const account of look.reads.accounts) {
      const outcome = await look.reads.run(account, 'GITHUB_LIST_PULL_REQUESTS', args);
      if (outcome.kind !== 'no_access') this.listedAt.set(key, this.now());
      if (outcome.kind !== 'answered') continue;
      this.keepAnswered(look.owner, prs, outcome.data);
      return account;
    }
    return undefined;
  }

  /** One pull request, on the first of these accounts that answers for it. */
  private async readOne(
    look: Look,
    pr: Asked,
    accounts: readonly string[]
  ): Promise<string | undefined> {
    const read: GithubRead = 'GITHUB_GET_A_PULL_REQUEST';
    const args = { ...repoArguments(pr.repo), pull_number: pr.number };
    let failed = false;
    for (const account of accounts) {
      if (look.singlesLeft <= 0) break;
      look.singlesLeft -= 1;
      const outcome = await look.reads.run(account, read, args);
      if (outcome.kind === 'no_access')
        look.singlesLeft += 1; // Nothing was sent.
      else failed = true;
      if (outcome.kind !== 'answered') continue;
      if (this.keepAnswered(look.owner, [pr], outcome.data)) return account;
    }
    if (failed) this.keep(look.owner, pr.ref, null);
    return undefined;
  }

  /** Keep every state the answer gives for these, and say whether it gave any. */
  private keepAnswered(
    owner: ConnectorOwnerAuthority,
    prs: readonly Asked[],
    data: unknown
  ): boolean {
    const states = statesIn(data, prs[0]!.repo, new Set(prs.map((pr) => pr.number)));
    for (const pr of prs) {
      const state = states.get(pr.number);
      if (state) this.keep(owner, pr.ref, state);
    }
    return states.size > 0;
  }

  private fresh(owner: ConnectorOwnerAuthority, ref: string) {
    const entry = this.kept.get(keyOf(owner, ref));
    return entry && entry.until > this.now() ? entry : undefined;
  }

  private keep(owner: ConnectorOwnerAuthority, ref: string, state: PullRequestState | null): void {
    const key = keyOf(owner, ref);
    this.kept.delete(key); // Set again, so the oldest is always first.
    this.kept.set(key, {
      state,
      until: this.now() + (state ? KEPT_MS[state] : FAILURE_KEPT_MS),
    });
    if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
  }

  /** Count one call to GitHub, unless this hour's are used up. */
  private spend(): boolean {
    this.calls = this.calls.filter((at) => at > this.now() - HOUR_MS);
    if (this.calls.length >= CALLS_PER_HOUR) return false;
    this.calls.push(this.now());
    return true;
  }
}

/** One owner's key for a pull request or a repository, so owners never share an answer. */
function keyOf(owner: ConnectorOwnerAuthority, name: string): string {
  const { ownerKind, ownerId } = ownerColumns(owner);
  return JSON.stringify([ownerKind, ownerId, name]);
}

function repoArguments(repoPath: string): { owner: string; repo: string } {
  const [owner = '', repo = ''] = repoPath.split('/');
  return { owner, repo };
}
