/**
 * The census's workflow naming rules (contributing/ci.md, "Naming workflows").
 *
 * 1. A workflow's `name:` is its file stem, in kebab-case: `name: ci-red-budget`
 *    in `ci-red-budget.yml`. `workflow_run` lists, `gh run list --workflow`,
 *    the Actions sidebar and issue titles then all say the same word.
 * 2. The stem starts with a group prefix, unless a job of the file reports a
 *    required check context (those keep the word people see on every PR), or
 *    the file is pinned by something outside the repo, with the reason, in
 *    `ci/workflow-names.yaml`.
 * 3. Every `workflow_run: workflows:` entry names a workflow that exists.
 *    GitHub matches the `name:`, and a name that matches nothing never errors:
 *    the listener just stops firing.
 *
 * Files that broke rule 1 or 2 when the rules landed sit in the file's
 * `pending` list until each is renamed. The list may only shrink: an entry
 * that now conforms, names no file, or was not in {@link PENDING_CEILING} is a
 * finding.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { Finding } from './finding.ts';
import type { HandFiles } from './load.ts';
import { describeZodError } from './schemas.ts';
import type { WorkflowModel } from './workflows.ts';

/** Where the naming exceptions live, relative to the repo root. */
export const WORKFLOW_NAMES_PATH = 'ci/workflow-names.yaml';

/** The group prefixes a workflow's file stem may start with. */
export const WORKFLOW_PREFIXES = [
  'ci',
  'check',
  'queue',
  'release',
  'security',
  'review',
  'desktop',
] as const;

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PREFIXED = new RegExp(`^(?:${WORKFLOW_PREFIXES.join('|')})-[a-z0-9]+(?:-[a-z0-9]+)*$`);
const WorkflowFile = z.string().regex(/^[\w.-]+\.ya?ml$/, 'a workflow file name');

/** `ci/workflow-names.yaml`: the exceptions to the naming rules. */
export const WorkflowNamesSchema = z
  .object({
    /** Files that keep their path for a reason outside the naming rules, each with the reason. Exempt from rule 2. */
    pinned: z
      .record(WorkflowFile, z.string().min(20))
      .nullish()
      .transform((v) => v ?? {}),
    /** Files still to be renamed. Exempt from rules 1 and 2; may only shrink. An empty list may be left blank. */
    pending: z
      .array(WorkflowFile)
      .nullish()
      .transform((v) => v ?? []),
  })
  .strict();

/**
 * Every file that broke rule 1 or 2 when the rules landed (2026-12-17). A
 * `pending` entry outside this set is refused, so the list can only shrink.
 */
export const PENDING_CEILING: ReadonlySet<string> = new Set([
  'after-merge-alert.yml',
  'app-frame-browser.yml',
  'auto-revert.yml',
  'browser-native-release-artifact.yml',
  'build-cache.yml',
  'cache-cleanup.yml',
  'claude.yml',
  'cli-smoke-test.yml',
  'codeql.yml',
  'codex-binary-macos.yml',
  'daily-release.yml',
  'daily-sweep.yml',
  'dependabot-lockfile-repair-request.yml',
  'dependabot-lockfile-repair.yml',
  'desktop-release.yml',
  'desktop-renderer.yml',
  'desktop-smoke.yml',
  'evals.yml',
  'harness-windows.yml',
  'hold-reason.yml',
  'main-red-alarm.yml',
  'neon-preview-sweep.yml',
  'publish-community.yml',
  'publish-docker.yml',
  'red-budget.yml',
  'release-publish.yml',
  'required-workflows-on-label-pr.yml',
  'rolling-bisect.yml',
  'site-build.yml',
  'thin-pr-shadow.yml',
  'update-homebrew.yml',
  'windows-custody-witness.yml',
  'windows-ordinary-smoke-witness.yml',
  'windows-package-dry-run.yml',
]);

type WorkflowNames = z.infer<typeof WorkflowNamesSchema>;

function loadWorkflowNames(root: string, findings: Finding[]): WorkflowNames | undefined {
  const rel = WORKFLOW_NAMES_PATH;
  const shape = `WorkflowNamesSchema in packages/ci-steward/src/naming.ts`;
  if (!existsSync(path.join(root, rel))) {
    findings.push({
      code: 'schema/missing-file',
      file: rel,
      message: `${rel} does not exist, and the census reads its naming exceptions from it.`,
      fix: `Create ${rel} (its shape is ${shape}).`,
    });
    return undefined;
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path.join(root, rel), 'utf8'));
  } catch (e) {
    findings.push({
      code: 'schema/parse',
      file: rel,
      message: `${rel} does not parse: ${e instanceof Error ? e.message : String(e)}`,
      fix: 'Fix the YAML syntax at the position named above.',
    });
    return undefined;
  }
  const result = WorkflowNamesSchema.safeParse(raw);
  if (result.success) return result.data;
  findings.push({
    code: 'schema/invalid',
    file: rel,
    message: `${rel} does not match its schema: ${describeZodError(result.error).join('; ')}`,
    fix: `Edit ${rel} so each field named above matches ${shape}.`,
  });
  return undefined;
}

/** Whether a workflow breaks rule 1: its `name:` is missing or is not its kebab-case stem. */
function breaksName(wf: WorkflowModel): boolean {
  return wf.name !== wf.stem || !KEBAB.test(wf.stem);
}

/**
 * Check every workflow against the naming rules.
 *
 * @param root - Repo root.
 * @param files - The loaded hand files (for the required contexts).
 * @param workflows - The parsed workflows.
 */
export function checkWorkflowNaming(
  root: string,
  files: HandFiles,
  workflows: readonly WorkflowModel[]
): Finding[] {
  const out: Finding[] = [];
  // Rule 3 needs no exceptions file, so it runs even when that file is broken.
  const declared = new Set(workflows.map((w) => w.name ?? w.path));
  for (const wf of workflows) {
    for (const listened of wf.triggers.get('workflow_run')?.workflows ?? []) {
      if (declared.has(listened)) continue;
      out.push({
        code: 'naming/workflow-run',
        file: wf.path,
        where: listened,
        message: `workflow_run listens to "${listened}", but no workflow has that name:, so this listener never fires.`,
        fix: `Change "${listened}" in ${wf.path} to the name: of the workflow it should follow.`,
      });
    }
  }

  const names = loadWorkflowNames(root, out);
  if (!names) return out;
  const rel = WORKFLOW_NAMES_PATH;
  const pending = new Set(names.pending);
  const contexts = files.requiredChecks?.contexts ?? [];
  const ownsRequired = (wf: WorkflowModel) =>
    wf.jobs.some((j) => j.checkName !== null && contexts.includes(j.checkName));
  const breaksPrefix = (wf: WorkflowModel) =>
    !PREFIXED.test(wf.stem) && !ownsRequired(wf) && !(wf.file in names.pinned);
  const byFile = new Map(workflows.map((w) => [w.file, w]));

  for (const wf of workflows) {
    if (pending.has(wf.file)) continue;
    if (breaksName(wf))
      out.push({
        code: 'naming/name',
        file: wf.path,
        message: KEBAB.test(wf.stem)
          ? `The workflow's name: is ${wf.name === undefined ? 'missing' : `"${wf.name}"`}, but it must equal the file stem, ${wf.stem}.`
          : `The file stem ${wf.stem} is not kebab-case (lowercase letters, digits and single hyphens).`,
        fix: KEBAB.test(wf.stem)
          ? `Set \`name: ${wf.stem}\` in ${wf.path}, and change every workflow_run list that named the old name.`
          : `Rename the file to a kebab-case stem and set name: to that stem.`,
      });
    if (breaksPrefix(wf))
      out.push({
        code: 'naming/prefix',
        file: wf.path,
        message: `${wf.file} starts with none of ${WORKFLOW_PREFIXES.map((p) => `${p}-`).join(', ')}, and none of its jobs reports a required check.`,
        fix: `Rename it to <prefix>-${wf.stem}.yml (and its name:) with the group it belongs to, or, if it must keep its path (something outside the repo depends on it), list it under pinned in ${rel} with the reason.`,
      });
  }

  for (const file of Object.keys(names.pinned)) {
    if (byFile.has(file)) continue;
    out.push({
      code: 'naming/pinned-missing',
      file: rel,
      where: file,
      message: `pinned names ${file}, which is not a workflow.`,
      fix: `Remove ${file} from pinned in ${rel}.`,
    });
  }
  const seen = new Set<string>();
  for (const file of names.pending) {
    const wf = byFile.get(file);
    if (seen.has(file)) {
      out.push({
        code: 'naming/pending-duplicate',
        file: rel,
        where: file,
        message: `pending lists ${file} more than once.`,
        fix: `Keep one row for ${file} in ${rel}.`,
      });
      continue;
    }
    seen.add(file);
    if (!PENDING_CEILING.has(file)) {
      out.push({
        code: 'naming/pending-grew',
        file: rel,
        where: file,
        message: `pending lists ${file}, which was not on it when the naming rules landed. The list may only shrink.`,
        fix: `Name ${file} by the rules instead, and remove it from pending in ${rel}.`,
      });
    } else if (!wf) {
      out.push({
        code: 'naming/pending-missing',
        file: rel,
        where: file,
        message: `pending lists ${file}, which is not a workflow any more.`,
        fix: `Remove ${file} from pending in ${rel}.`,
      });
    } else if (!breaksName(wf) && !breaksPrefix(wf)) {
      out.push({
        code: 'naming/pending-stale',
        file: rel,
        where: file,
        message: `${file} now follows the naming rules but is still listed as pending.`,
        fix: `Remove ${file} from pending in ${rel}.`,
      });
    }
  }
  return out;
}
