/**
 * Security's secrets-scope check (DOR-4030, F2): with a token that may list
 * secrets, it passes only when each environment holds its secrets and no copy
 * sits at repository, organization or Dependabot level; it says it cannot tell
 * (exit 2) rather than pass when a read is refused.
 */
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { replayGh, type Recording } from '../gh.ts';
import { loadHandFiles, type HandFiles } from '../load.ts';
import { checkSecretsScope, main, report } from '../secrets-scope.ts';
import { baseSpec, writeRepo } from './fixture.ts';

type Rest = Recording['rest'];
const page = (path: string) => `${path}?per_page=100&page=1`;
const REPO_SECRETS = page('repos/o/r/actions/secrets');
const ORG_SECRETS = page('repos/o/r/actions/organization-secrets');
const BOT_SECRETS = page('repos/o/r/dependabot/secrets');
const ENV = 'repos/o/r/environments/release';
const ENV_SECRETS = page(`${ENV}/secrets`);

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** ci/config.yaml with one environment, `release`, holding CSC_LINK and APPLE_ID. */
function files(): HandFiles {
  const root = writeRepo(baseSpec());
  dirs.push(root);
  const f = loadHandFiles(root).files!;
  f.config.secret_environments = [
    {
      name: 'release',
      reviewers: [],
      prevent_self_review: false,
      refs: [{ name: 'main', type: 'branch' }],
      secrets: ['CSC_LINK', 'APPLE_ID'],
    },
  ];
  return f;
}

const names = (...list: string[]) => ({
  total_count: list.length,
  secrets: list.map((name) => ({ name })),
});
const httpError = (status: number, text: string) =>
  Object.assign(new Error(`gh: ${text} (HTTP ${status})`), {
    stderr: `gh: ${text} (HTTP ${status})`,
  });

/** Everything in place. */
function healthy(): Rest {
  return {
    [REPO_SECRETS]: names('CLAUDE_CODE_OAUTH_TOKEN'),
    [ENV]: {
      name: 'release',
      can_admins_bypass: false,
      protection_rules: [{ type: 'branch_policy' }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    },
    [`${ENV}/deployment-branch-policies?per_page=100`]: {
      total_count: 1,
      branch_policies: [{ id: 1, name: 'main', type: 'branch' }],
    },
    [ENV_SECRETS]: names('CSC_LINK', 'APPLE_ID'),
    [ORG_SECRETS]: names(),
    [BOT_SECRETS]: names('CLAUDE_CODE_OAUTH_TOKEN'),
  };
}

const check = (rest: Rest) => checkSecretsScope(replayGh({ rest }), files());

describe('checkSecretsScope', () => {
  it('passes when every secret lives only in its environment', () => {
    expect(check(healthy())).toEqual({ failures: [], unreadable: [] });
  });

  it.each<[string, (rest: Rest) => void, RegExp]>([
    [
      'a repository copy left',
      (r) => (r[REPO_SECRETS] = names('CSC_LINK')),
      /repository level again: CSC_LINK\b/,
    ],
    [
      'an environment missing a secret',
      (r) => (r[ENV_SECRETS] = names('CSC_LINK')),
      /The release environment does not hold APPLE_ID\. Add them there before deleting/,
    ],
    [
      'an organization secret of the same name',
      (r) => (r[ORG_SECRETS] = names('APPLE_ID')),
      /APPLE_ID is also among the organization secrets/,
    ],
    [
      'a Dependabot secret of the same name',
      (r) => (r[BOT_SECRETS] = names('CSC_LINK', 'APPLE_ID')),
      /CSC_LINK, APPLE_ID are also among the Dependabot secrets/,
    ],
  ])('names the gap: %s', (_label, plant, want) => {
    const rest = healthy();
    plant(rest);
    const result = check(rest);
    expect(result.unreadable).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatch(want);
  });

  it.each<[string, string]>([
    ['repository', REPO_SECRETS],
    ['environment', ENV_SECRETS],
    ['organization', ORG_SECRETS],
    ['Dependabot', BOT_SECRETS],
  ])('cannot tell, never passes, when the %s secrets may not be listed', (_label, key) => {
    const rest = healthy();
    rest[key] = httpError(403, 'Resource not accessible by integration');
    const result = check(rest);
    expect(result.failures).toEqual([]);
    expect(result.unreadable).toHaveLength(1);
  });
});

describe('checkSecretsScope fails closed', () => {
  const NOT_FOUND = httpError(404, 'Not Found');
  it.each<[string, (rest: Rest) => void]>([
    // GitHub often answers a token without access with 404, not 403.
    ['the organization list answers 404', (r) => (r[ORG_SECRETS] = NOT_FOUND)],
    ['the Dependabot list answers 404', (r) => (r[BOT_SECRETS] = NOT_FOUND)],
    ["a readable environment's secrets answer 404", (r) => (r[ENV_SECRETS] = NOT_FOUND)],
    [
      'the environment itself is refused',
      (r) => (r[ENV] = httpError(403, 'Resource not accessible by integration')),
    ],
    ['the environment read fails outright', (r) => (r[ENV] = httpError(502, 'Bad Gateway'))],
  ])('cannot tell when %s', (_label, plant) => {
    const rest = healthy();
    plant(rest);
    const result = check(rest);
    expect(result.unreadable.length).toBeGreaterThan(0);
  });

  it('names a gone environment once, as a gap, not as unread', () => {
    const rest = healthy();
    rest[ENV] = httpError(404, 'Not Found');
    rest[ENV_SECRETS] = httpError(404, 'Not Found');
    const result = check(rest);
    expect(result.unreadable).toEqual([]);
    expect(result.failures).toEqual([expect.stringMatching(/release .*it does not exist/)]);
  });
});

describe('report and main', () => {
  const sink = () => {
    const lines: string[] = [];
    const push = (s: string) => void lines.push(s);
    return { text: () => lines.join(''), io: { out: push, err: push } };
  };
  const exitFor = (rest: Rest) => {
    const s = sink();
    return { code: report(check(rest), ['release'], s.io), text: s.text() };
  };

  it('exits 0 with an OK line when all is in place', () => {
    const { code, text } = exitFor(healthy());
    expect(code).toBe(0);
    expect(text).toMatch(/^OK: release each hold their secrets/);
  });

  it('exits 1 and names the gap', () => {
    const rest = healthy();
    rest[REPO_SECRETS] = names('APPLE_ID');
    const { code, text } = exitFor(rest);
    expect(code).toBe(1);
    expect(text).toMatch(/^GAP: .*APPLE_ID[\s\S]*1 gap\(s\)/);
  });

  it('exits 2 when a read is refused, even beside a gap', () => {
    const rest = healthy();
    rest[REPO_SECRETS] = names('APPLE_ID');
    rest[ORG_SECRETS] = httpError(403, 'Resource not accessible by integration');
    const { code, text } = exitFor(rest);
    expect(code).toBe(2);
    expect(text).toMatch(/GAP: [\s\S]*UNREAD: [\s\S]*Could not check everything/);
  });

  it('exits 2 when ci/config.yaml lists no environments', () => {
    const root = writeRepo(baseSpec());
    dirs.push(root);
    const s = sink();
    expect(main(root, s.io, replayGh({ rest: {} }))).toBe(2);
    expect(s.text()).toMatch(/lists no secret_environments/);
  });
});
