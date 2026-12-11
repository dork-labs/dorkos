/**
 * Security's secrets-scope check (DOR-4030, posture note F2): are the
 * signing, publishing and automation secrets in ci/config.yaml's
 * `secret_environments` reachable only through their environments?
 *
 *   bash scripts/secrets-scope-check.sh
 *
 * It runs the collector's alarm ({@link checkSecretEnvironments}) with the
 * caller's own `gh` token, which, unlike the collector's, may list secrets, and
 * adds what only such a token can see: each environment holds its secrets, and
 * no organization or Dependabot secret of the same name reaches the
 * repository (either would be read as `secrets.NAME` by any job). The collector
 * reports the repository-level part as not checked and leaves it to Security;
 * this is that check. Names and settings only: GitHub never returns a value.
 *
 * Exit 0: all in place. Exit 1: names each gap. Exit 2: a read this check needs
 * was refused or failed, so it cannot say.
 */
import { realpathSync } from 'node:fs';
import { createGh, BudgetExhausted, type Gh } from './gh.ts';
import { CONFIG_PATH, loadHandFiles, type HandFiles } from './load.ts';
import { checkSecretEnvironments } from './secret-environments.ts';

/** What the check found: `failures` are gaps; `unreadable` are reads it could not make. */
export interface SecretsScopeResult {
  failures: string[];
  unreadable: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const errorText = (e: unknown): string =>
  `${e instanceof Error ? e.message : String(e)} ${String((e as { stderr?: unknown }).stderr ?? '')}`;

const isNotFound = (e: unknown): boolean => /HTTP 404|Not Found/i.test(errorText(e));

/** Every secret name a paged `{secrets: [{name}]}` list holds. Any failed read throws. */
function secretNames(gh: Gh, path: string): string[] {
  const names: string[] = [];
  for (let page = 1; ; page++) {
    const body = gh.rest(`${path}?per_page=100&page=${page}`);
    if (!isObj(body) || !Array.isArray(body.secrets)) throw new Error(`Malformed list at ${path}`);
    const batch = body.secrets.filter(isObj).map((s) => String(s.name));
    names.push(...batch);
    if (batch.length < 100) return names;
  }
}

/** Whether the environment itself is gone (its 404 is then a gap the alarm already named). */
function environmentGone(gh: Gh, path: string): boolean {
  try {
    gh.rest(path);
    return false;
  } catch (e) {
    if (e instanceof BudgetExhausted) throw e;
    return isNotFound(e);
  }
}

/**
 * Check every configured environment's secrets from the caller's token. Every
 * read it could not make lands in `unreadable`, never in a pass: GitHub often
 * answers a token without access with 404, not 403.
 *
 * @param gh - A client whose token may list repository, environment,
 *   organization and Dependabot secrets.
 * @param files - The hand files (`secret_environments`, `github_repo`).
 */
export function checkSecretsScope(gh: Gh, files: HandFiles): SecretsScopeResult {
  const out: SecretsScopeResult = { failures: [], unreadable: [] };
  try {
    const base = checkSecretEnvironments(gh, files, { strict: true });
    out.failures.push(...base.failures);
    // The alarm's wording is for the collector; here the caller's token is the one short of access.
    out.unreadable.push(...base.notChecked.map((n) => `${n} Your token was refused this read.`));
  } catch (e) {
    if (e instanceof BudgetExhausted) throw e;
    out.unreadable.push(`The environment settings could not be read: ${errorText(e).trim()}.`);
  }
  const repo = files.config.github_repo;
  const wants = files.config.secret_environments;
  const listed = (what: string, path: string): string[] | null => {
    try {
      return secretNames(gh, path);
    } catch (e) {
      if (e instanceof BudgetExhausted) throw e;
      out.unreadable.push(`Could not list the ${what}: ${errorText(e).trim()}.`);
      return null;
    }
  };

  for (const want of wants) {
    const envPath = `repos/${repo}/environments/${encodeURIComponent(want.name)}`;
    let held: string[] | null;
    try {
      held = secretNames(gh, `${envPath}/secrets`);
    } catch (e) {
      if (e instanceof BudgetExhausted) throw e;
      // A gone environment is already a gap above; any other refusal is unread.
      if (!(isNotFound(e) && environmentGone(gh, envPath)))
        out.unreadable.push(
          `Could not list the ${want.name} environment's secrets: ${errorText(e).trim()}.`
        );
      held = null;
    }
    const have = held;
    const missing = have === null ? [] : want.secrets.filter((s) => !have.includes(s));
    if (missing.length)
      out.failures.push(
        `The ${want.name} environment does not hold ${missing.join(', ')}. Add them there before deleting any repository copy, or the jobs that read them get nothing.`
      );
  }
  const scoped = wants.flatMap((w) => w.secrets);
  for (const [what, path] of [
    ['organization secrets this repository can read', `repos/${repo}/actions/organization-secrets`],
    ['Dependabot secrets', `repos/${repo}/dependabot/secrets`],
  ] as const) {
    const names = listed(what, path);
    const leaked = names === null ? [] : scoped.filter((s) => names.includes(s));
    if (leaked.length)
      out.failures.push(
        `${leaked.join(', ')} ${leaked.length === 1 ? 'is' : 'are'} also among the ${what}, which any job reads as secrets.NAME. Delete ${leaked.length === 1 ? 'it' : 'them'} there (DOR-4030).`
      );
  }
  return out;
}

/** Where the report goes. */
export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
}

/**
 * Print a result and give its exit code: anything unreadable is 2, whatever
 * else it found, because then nobody checked everything.
 *
 * @param result - What {@link checkSecretsScope} found.
 * @param environments - The configured environment names, for the OK line.
 * @param io - Where the report goes.
 * @returns 0 when all is in place, 1 on a gap, 2 when it could not tell.
 */
export function report(result: SecretsScopeResult, environments: string[], io: Io): number {
  for (const f of result.failures) io.out(`GAP: ${f}\n`);
  for (const u of result.unreadable) io.out(`UNREAD: ${u}\n`);
  if (result.unreadable.length) {
    io.out('Could not check everything; run it with a token that may list secrets.\n');
    return 2;
  }
  if (result.failures.length) {
    io.out(
      `${result.failures.length} gap(s). Steps: contributing/ci.md, "Secrets and environments".\n`
    );
    return 1;
  }
  io.out(
    `OK: ${environments.join(', ')} each hold their secrets, deploy only their refs, and no copy is left anywhere else.\n`
  );
  return 0;
}

/**
 * Load ci/config.yaml, run the check with the caller's `gh` and print it.
 *
 * @param root - The repository root (holds ci/config.yaml).
 * @param io - Where the report goes.
 * @param gh - The client; the default runs `gh` with the caller's token.
 * @returns 0 when all is in place, 1 on a gap, 2 when it could not tell.
 */
export function main(root: string, io: Io, gh?: Gh): number {
  const { files } = loadHandFiles(root);
  if (!files) {
    io.err(`No readable ${CONFIG_PATH} under ${root}.\n`);
    return 2;
  }
  const wants = files.config.secret_environments;
  if (wants.length === 0) {
    io.err(`${CONFIG_PATH} lists no secret_environments; nothing to check.\n`);
    return 2;
  }
  return report(
    checkSecretsScope(gh ?? createGh({ budget: 200 }), files),
    wants.map((w) => w.name),
    io
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === import.meta.filename;
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv[2] ?? process.cwd(), {
      out: (s) => process.stdout.write(s),
      err: (s) => process.stderr.write(s),
    });
  } catch (e) {
    process.stderr.write(`secrets-scope: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  }
}
