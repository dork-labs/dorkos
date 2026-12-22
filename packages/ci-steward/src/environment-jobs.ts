/**
 * The census's environment-job checks (DOR-4030, Security M2 and M3), over
 * every workflow:
 *
 * - **Pins.** Every `uses:` in a job that names an environment, or whose
 *   GITHUB_TOKEN can write contents, packages or id-token, is pinned to a full
 *   commit SHA (or a `docker://` image to a digest), with no exceptions. The
 *   action's code runs beside those secrets and that token, and a tag can be
 *   moved by whoever controls the action's repository.
 * - **Placement.** A job that reads a secret listed under
 *   `secret_environments` names that secret's environment. Outside it the
 *   secret reads as empty (it is not at repository level), and a job that
 *   quietly gets nothing (an App token minted from an empty key) fails open.
 *   Nor may a workflow-level `env:` read one: every job sees it.
 * - **Wholesale reads.** No job uses `secrets: inherit`, `toJSON(secrets)` or
 *   a computed `secrets[...]`: each reaches secrets the placement check cannot
 *   see by name (Security's F2, Dec 11).
 */
import type { Finding } from './finding.ts';
import type { HandFiles } from './load.ts';
import type { JobModel, WorkflowModel } from './workflows.ts';

const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
const PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

/**
 * Whether an action reference is pinned to something that cannot move.
 *
 * @param uses - The step's `uses:` as written.
 * @internal Exported for testing.
 */
export function isPinned(uses: string): boolean {
  return PINNED.test(uses) || PINNED_IMAGE.test(uses);
}

/** Whether the job names any environment at all (an expression counts). */
const hasEnvironment = (job: JobModel): boolean =>
  job.environment !== undefined && job.environment.trim() !== '';

/** The GITHUB_TOKEN scopes that can publish: a release, an image, a signed provenance. */
const PUBLISHING_SCOPES = ['contents', 'packages', 'id-token'] as const;

/**
 * Whether a `permissions:` value lets GITHUB_TOKEN write a publishing scope.
 * Absent means the repository default, which is read (checked 2026-11-19), so
 * it does not count; the tag gate treats absent as write for its own reasons.
 *
 * @param perms - The job's `permissions:`, else the workflow's.
 */
function canPublish(perms: unknown): boolean {
  if (perms === 'write-all') return true;
  if (typeof perms !== 'object' || perms === null || Array.isArray(perms)) return false;
  const scopes = perms as Record<string, unknown>;
  return PUBLISHING_SCOPES.some((s) => scopes[s] === 'write');
}

/** Why a job's actions must be pinned, for the finding's message. */
function pinReason(job: JobModel, wf: WorkflowModel): string | undefined {
  if (hasEnvironment(job)) return `names the ${job.environment} environment`;
  if (canPublish(job.permissions ?? wf.permissions)) {
    return 'lets GITHUB_TOKEN write contents, packages or id-token';
  }
  return undefined;
}

/**
 * Whether the job's `environment:` names `name`: exactly, or as a quoted
 * literal inside an expression.
 */
function names(job: JobModel, name: string): boolean {
  const env = job.environment;
  if (env === undefined) return false;
  return env === name || (env.includes('${{') && env.includes(`'${name}'`));
}

/** Escape a string for use inside a RegExp. */
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` reads `secret`: `secrets.X` or `secrets['X']`, any case (GitHub's contexts are). */
const reads = (text: string, secret: string): boolean =>
  new RegExp(
    `secrets\\.${escape(secret)}\\b|secrets\\[\\s*['"]${escape(secret)}['"]\\s*\\]`,
    'i'
  ).test(text);

/** Every `${{ … }}` expression in a stringified job or block, joined; shell text never counts. */
const expressions = (text: string): string => (text.match(/\$\{\{[\s\S]*?\}\}/g) ?? []).join('\n');

/**
 * Ways to reach every secret, or one chosen at run time, that the placement
 * check cannot see by name: a reusable call's `secrets: inherit` (matched on
 * the stringified job), and, inside an expression, `toJSON(secrets)` and
 * `secrets[<not a quoted name>]` (expressions quote with `'`).
 */
const WHOLESALE: ReadonlyArray<readonly [(text: string) => boolean, string]> = [
  [(t) => t.includes('"secrets":"inherit"'), '`secrets: inherit`'],
  [(t) => /toJSON\(\s*secrets\s*\)/i.test(expressions(t)), '`toJSON(secrets)`'],
  [(t) => /secrets\[\s*(?!')/i.test(expressions(t)), 'a computed `secrets[...]` name'],
];

/**
 * Check pins and secret placement across every workflow.
 *
 * @param files - The hand files.
 * @param workflows - The parsed workflows.
 */
export function checkEnvironmentJobs(
  files: HandFiles,
  workflows: readonly WorkflowModel[]
): Finding[] {
  const out: Finding[] = [];
  const wants = files.config.secret_environments;

  for (const wf of workflows) {
    // A workflow-level `env:` is every job's, whatever environment each names.
    const wfEnv = wf.env === undefined ? '' : JSON.stringify(wf.env);
    const shared = wants.flatMap((w) => w.secrets).filter((s) => reads(wfEnv, s));
    if (shared.length) {
      out.push({
        code: 'environment-secrets/workflow-env',
        file: wf.path,
        where: 'env',
        message: `The workflow-level env: reads ${shared.join(', ')}, so every job in ${wf.file} gets them, inside its environment or not.`,
        fix: `Move the read into the env: of the one step that needs it, in a job that names the secret's environment.`,
      });
    }
    const blocks: Array<readonly [string, string, string]> = [
      ['env', 'The workflow-level env:', wfEnv],
      ...wf.jobs.map((job) => [job.id, `Job ${job.id}`, job.text] as const),
    ];
    for (const [where, who, text] of blocks) {
      for (const [uses, what] of WHOLESALE) {
        if (!uses(text)) continue;
        out.push({
          code: 'environment-secrets/wholesale',
          file: wf.path,
          where,
          message: `${who} uses ${what}, which can reach every secret, including those kept in an environment, without naming one.`,
          fix: `Name each secret needed (\`secrets.NAME\`) in the one job and step that needs it, and pass a reusable workflow only those under \`secrets:\`.`,
        });
      }
    }
    for (const job of wf.jobs) {
      const reason = pinReason(job, wf);
      if (reason !== undefined) {
        for (const step of job.steps) {
          if (step.uses === undefined || isPinned(step.uses)) continue;
          out.push({
            code: 'environment-pins/unpinned',
            file: wf.path,
            where: `${job.id}: ${step.uses}`,
            message: `Job ${job.id} ${reason}, but its step uses ${step.uses}, which is not pinned to a commit SHA. Whoever can move that tag can run code with the job's secrets and token.`,
            fix: `Pin it to the full commit SHA with the version as a comment (\`uses: owner/repo@<40 hex> # vX.Y.Z\`); reuse a SHA already pinned in .github/workflows for the same version.`,
          });
        }
      }
      for (const want of wants) {
        if (names(job, want.name)) continue;
        const read = want.secrets.filter((s) => reads(job.text, s));
        if (read.length === 0) continue;
        out.push({
          code: 'environment-secrets/outside-environment',
          file: wf.path,
          where: job.id,
          message: `Job ${job.id} reads ${read.join(', ')}, which live only in the ${want.name} environment, but it does not name ${want.name}. There they read as empty, and the job runs without them.`,
          fix: `Give ${job.id} \`environment: ${want.name}\` (and whatever that environment's refs need), or stop reading ${read.join(', ')}.`,
        });
      }
    }
  }
  return out;
}
