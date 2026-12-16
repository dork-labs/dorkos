/**
 * Known-vulnerability check for a staged package's npm libraries (DOR-2395).
 *
 * The install fetches a package's libraries with `npm install --no-audit`
 * (`npm-dependencies.ts`), so until now nothing ever asked whether what landed
 * has known security problems. This runs `npm audit` once, in the staging
 * directory, right after a successful library install and before the staged
 * tree is moved into place, and turns what it finds into one plain warning.
 *
 * ## The source
 *
 * npm's own audit: the registry's advisory endpoint (backed by the GitHub
 * Advisory Database), reached through the same registry and the same user
 * config the install already used, so no new third party learns what the
 * person installs.
 *
 * ## What the person sees
 *
 * - Findings: ONE warning on the install or update result, which the installer
 *   also keeps on the installed record (`dependencyWarnings`), counting
 *   vulnerable libraries (not advisories) by severity. Only critical and high findings are named, at most
 *   {@link AUDIT_NAMED_MAX} of them; moderate and low are counted, never
 *   named; `info` is not a problem and is left out.
 * - Nothing found: nothing said.
 * - The audit could not answer (offline, a registry with no audit endpoint, no
 *   lockfile, a timeout, output too large or not npm's JSON):
 *   {@link AUDIT_UNAVAILABLE_WARNING} on the result only, never kept on the
 *   installed record, and the reason in the log.
 *
 * It never blocks an install: the package's own files are useful without its
 * libraries, and a known problem in a library is the person's call to weigh.
 *
 * ## Outside text
 *
 * An advisory's title is written by whoever filed it, and a library's name by
 * whoever published it. Names are kept only when they look like an npm name;
 * titles are reduced to plain text ({@link plainAdvisoryText}): links,
 * markdown and control characters removed, hidden characters shown, length
 * capped. Every warning that carries them starts with
 * `NPM_AUDIT_FINDINGS_PREFIX` (`@dorkos/shared/marketplace-schemas`), which is how the agent-tool read table
 * (`core/capabilities/dorkos-tool-reads.ts`) marks a turn that reads one.
 *
 * ## Containment
 *
 * The same rules as the install: the package's own `.npmrc` is already gone
 * (`installStagedNpmDependencies` removes it first), and the guarantees live
 * in argv — `--ignore-scripts`, `--global=false`, `--no-workspaces`. Audit
 * runs no package code. Its output is bounded ({@link NPM_AUDIT_OUTPUT_MAX_BYTES})
 * and parsed as untrusted JSON.
 *
 * @module services/marketplace/lib/npm-audit
 */
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Logger } from '@dorkos/shared/logger';
import {
  NPM_AUDIT_FINDINGS_PREFIX,
  NPM_AUDIT_UNAVAILABLE_WARNING,
  revealHiddenCharacters,
} from '@dorkos/shared/marketplace-schemas';
import { childEnvironment } from '@dorkos/shared/child-environment';

/** How long one audit may run before it is killed. */
const NPM_AUDIT_TIMEOUT_MS = 60_000;

/**
 * The most of npm's audit output the runner reads. Audit JSON has to be read
 * whole to parse, so past this the check reports it could not answer rather
 * than parse a cut document.
 *
 * @internal Exported for testing.
 */
export const NPM_AUDIT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * How many critical or high findings the warning names.
 *
 * @internal Exported for testing.
 */
export const AUDIT_NAMED_MAX = 3;

/**
 * The longest advisory title the warning quotes, in characters.
 *
 * @internal Exported for testing.
 */
export const AUDIT_TITLE_MAX_CHARS = 80;

/**
 * Said when the audit could not answer. Carries no outside text, and is said on
 * the result only: the installer leaves it off the installed record
 * ({@link recordableDependencyWarnings}).
 *
 * @internal Exported for testing.
 */
export const AUDIT_UNAVAILABLE_WARNING = NPM_AUDIT_UNAVAILABLE_WARNING;

/**
 * The dependency warnings worth keeping on the installed record: all of them
 * except {@link AUDIT_UNAVAILABLE_WARNING}, which belongs to the result of the
 * install that could not check, not to the package afterwards.
 *
 * @param warnings - An install result's `dependencyWarnings`.
 */
export function recordableDependencyWarnings(warnings: readonly string[] | undefined): string[] {
  return (warnings ?? []).filter((warning) => warning !== AUDIT_UNAVAILABLE_WARNING);
}

/** npm's severities, least to most severe. */
const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'] as const;
type Severity = (typeof SEVERITIES)[number];

/** The severities the warning counts, most severe first. `info` is not a problem. */
const COUNTED: readonly Severity[] = ['critical', 'high', 'moderate', 'low'];

/** The severities the warning names. */
const NAMED: ReadonlySet<Severity> = new Set(['critical', 'high']);

/** A fully-resolved npm audit invocation. */
interface NpmAuditCommand {
  /** Executable name — `npm.cmd` on Windows, `npm` everywhere else. */
  command: string;
  /** Arguments. The containment guarantees live here. */
  args: string[];
  /** Directory npm runs in — the staged package root. */
  cwd: string;
}

/**
 * What one audit run produced. `ok` means npm ran to the end and printed
 * something; npm exits non-zero when it finds problems, so the exit code is
 * not a failure by itself.
 */
type NpmAuditOutcome = { ok: true; stdout: string } | { ok: false; detail: string };

/** Runs one {@link NpmAuditCommand}. Injected so tests need no registry. */
export type NpmAuditRunner = (command: NpmAuditCommand) => Promise<NpmAuditOutcome>;

/** One named finding: a library and its most severe advisory's title. */
interface NamedFinding {
  /** The library's npm name. */
  name: string;
  /** `critical` or `high`. */
  severity: Severity;
  /** The advisory's title as plain text, when npm gave one. */
  title?: string;
}

/** What an audit found, ready to say. */
interface AuditFindings {
  /** How many vulnerable libraries at each counted severity. */
  counts: Record<'critical' | 'high' | 'moderate' | 'low', number>;
  /** Critical and high findings, most severe first, then by name. */
  named: NamedFinding[];
}

/**
 * Build the audit invocation for a staged package directory.
 *
 * @param dir - Absolute path to the staged package root (npm's cwd).
 * @internal Exported for testing.
 */
export function npmAuditCommand(dir: string): NpmAuditCommand {
  return {
    command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    args: [
      'audit',
      '--json',
      '--omit=dev',
      '--ignore-scripts',
      '--global=false',
      '--no-workspaces',
      '--loglevel=error',
    ],
    cwd: dir,
  };
}

/**
 * npm's package-name grammar, scoped or not, at most 214 characters. Capitals
 * are allowed for display: registry names from before npm required lowercase
 * (`JSONStream`) still appear in audits.
 */
const NPM_NAME = /^(?:@[a-zA-Z0-9-~][a-zA-Z0-9-._~]*\/)?[a-zA-Z0-9-~][a-zA-Z0-9-._~]*$/;

/**
 * Reduce an advisory's text to plain words: links, markdown punctuation and
 * control characters removed, whitespace collapsed, capped at
 * {@link AUDIT_TITLE_MAX_CHARS}, and every hidden or direction-changing
 * character shown by its code point.
 *
 * @param text - Text from an advisory, written by whoever filed it.
 * @returns Plain text, or an empty string when nothing is left.
 * @internal Exported for testing.
 */
export function plainAdvisoryText(text: string): string {
  const plain = text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    // eslint-disable-next-line no-control-regex -- control characters are what is being removed
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[`*_[\]()<>#|~"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Shown first, then capped: each hidden character grows to an 8-character
  // marker, so capping first would let a title of them run far past the cap.
  const revealed = revealHiddenCharacters(plain);
  if (revealed.length <= AUDIT_TITLE_MAX_CHARS) return revealed;
  let cut = revealed.slice(0, AUDIT_TITLE_MAX_CHARS - 1);
  // Never leave half a marker: drop a `<U+…` the cut left without its `>`.
  const open = cut.lastIndexOf('<');
  if (open !== -1 && !cut.slice(open).includes('>') && /^<U\+/.test(revealed.slice(open))) {
    cut = cut.slice(0, open);
  }
  return `${cut.trimEnd()}…`;
}

const count = z.number().int().nonnegative().catch(0);
const AuditDocumentSchema = z.object({
  metadata: z.object({
    vulnerabilities: z.object({
      critical: count.optional(),
      high: count.optional(),
      moderate: count.optional(),
      low: count.optional(),
    }),
  }),
  vulnerabilities: z.record(z.string(), z.unknown()).optional(),
});
const VulnerabilitySchema = z.object({
  severity: z.enum(SEVERITIES),
  via: z.array(z.unknown()).optional(),
});
const AdvisorySchema = z.object({ title: z.string(), severity: z.enum(SEVERITIES).optional() });

/**
 * Read npm audit's JSON (npm 7 and later). Untrusted: an entry that does not
 * have npm's shape is skipped, a name that is not an npm name is never shown,
 * and a document that is not npm's audit JSON at all (an `error` object, npm
 * 6's format, anything else) reads as no answer.
 *
 * @param stdout - What `npm audit --json` printed.
 * @returns What it found, or `null` when it did not answer. Named findings are
 *   most severe first, titled before untitled, then by name.
 * @internal Exported for testing.
 */
export function parseNpmAudit(stdout: string): AuditFindings | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (raw && typeof raw === 'object' && 'error' in raw) return null;
  const parsed = AuditDocumentSchema.safeParse(raw);
  if (!parsed.success) return null;
  // Libraries, not advisories: one per entry of the `vulnerabilities` map, at
  // that library's own severity, however many advisories it has. npm's
  // `metadata.vulnerabilities` counts the same way, but the map is what is
  // read here, so the counts and the names come from one place. Only a
  // document with no map at all falls back to the totals.
  const totals = parsed.data.metadata.vulnerabilities;
  const counts =
    parsed.data.vulnerabilities === undefined
      ? {
          critical: totals.critical ?? 0,
          high: totals.high ?? 0,
          moderate: totals.moderate ?? 0,
          low: totals.low ?? 0,
        }
      : { critical: 0, high: 0, moderate: 0, low: 0 };

  const named: NamedFinding[] = [];
  for (const [name, value] of Object.entries(parsed.data.vulnerabilities ?? {})) {
    const entry = VulnerabilitySchema.safeParse(value);
    if (!entry.success) continue;
    const severity = entry.data.severity;
    if (severity !== 'info') counts[severity] += 1;
    if (!NAMED.has(severity)) continue;
    if (name.length > 214 || !NPM_NAME.test(name)) continue;
    const advisory = (entry.data.via ?? [])
      .map((via) => AdvisorySchema.safeParse(via))
      .find((via) => via.success && via.data.severity === entry.data.severity);
    const title = advisory?.success ? plainAdvisoryText(advisory.data.title) : '';
    named.push({ name, severity: entry.data.severity, ...(title && { title }) });
  }
  // Most severe first; within a severity, a library with its own advisory
  // title before one that is only vulnerable through another (an untitled
  // parent), so the parents never push the real culprit out of the names shown.
  named.sort(
    (a, b) =>
      SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
      Number(b.title !== undefined) - Number(a.title !== undefined) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
  return { counts, named };
}

/**
 * Say what an audit found in one sentence a person can act on, or nothing
 * when it found no problems.
 *
 * @param findings - What the audit found.
 * @param installPath - Where the package is installed, for the remedy.
 * @internal Exported for testing.
 */
export function formatAuditWarning(findings: AuditFindings, installPath: string): string | null {
  const total = COUNTED.reduce((sum, severity) => sum + findings.counts[severity as 'low'], 0);
  if (total === 0) return null;
  const bySeverity = COUNTED.filter((s) => findings.counts[s as 'low'] > 0)
    .map((s) => `${findings.counts[s as 'low']} ${s}`)
    .join(', ');
  const shown = findings.named.slice(0, AUDIT_NAMED_MAX);
  const more = findings.named.length - shown.length;
  const named =
    shown.length === 0
      ? ''
      : ` Most serious: ${shown
          .map((f) => `${f.name} (${f.severity}${f.title ? `: "${f.title}"` : ''})`)
          .join(', ')}${more > 0 ? `, and ${more} more` : ''}.`;
  return (
    `${NPM_AUDIT_FINDINGS_PREFIX} ${total} of this package's libraries (${bySeverity}).${named} ` +
    `The package is installed. To see each problem and whether a fix exists, run \`npm audit --omit=dev\` in ${installPath}.`
  );
}

/**
 * Audit a staged package's libraries and say what was found. Call only after
 * a successful library install. Never throws.
 *
 * @param opts - Staging directory, the eventual install path (named in the
 *   remedy), a logger, and an optional runner override for tests.
 * @returns No warning when nothing was found, one warning otherwise.
 */
export async function auditStagedNpmDependencies(opts: {
  stagingDir: string;
  installPath: string;
  logger: Logger;
  run?: NpmAuditRunner;
}): Promise<string[]> {
  let outcome: NpmAuditOutcome;
  try {
    outcome = await (opts.run ?? spawnNpmAudit)(npmAuditCommand(opts.stagingDir));
  } catch (err) {
    outcome = { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
  const findings = outcome.ok ? parseNpmAudit(outcome.stdout) : null;
  if (findings === null) {
    const why = outcome.ok ? 'npm audit printed something that is not its JSON' : outcome.detail;
    opts.logger.warn(
      `[marketplace/npm] Could not check the libraries of ${opts.installPath} for known problems: ${why.slice(0, 500)}`
    );
    return [AUDIT_UNAVAILABLE_WARNING];
  }
  const warning = formatAuditWarning(findings, opts.installPath);
  if (warning === null) return [];
  opts.logger.warn(`[marketplace/npm] ${warning}`);
  return [warning];
}

/**
 * The real runner: spawn npm audit, read its stdout up to
 * {@link NPM_AUDIT_OUTPUT_MAX_BYTES}, and stop it after
 * {@link NPM_AUDIT_TIMEOUT_MS}. A non-zero exit with output is still an
 * answer (npm exits 1 when it finds problems); stderr is kept only for the
 * log.
 *
 * @param command - The audit command to run.
 * @param timeoutMs - How long it may run; tests shorten it.
 * @internal Exported for tests; installs reach it as the default runner.
 */
export async function spawnNpmAudit(
  command: NpmAuditCommand,
  timeoutMs: number = NPM_AUDIT_TIMEOUT_MS
): Promise<NpmAuditOutcome> {
  return new Promise<NpmAuditOutcome>((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let overflow = false;
    let stderr = '';
    let settled = false;
    const finish = (outcome: NpmAuditOutcome): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      env: childEnvironment('npm-install'),
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (overflow) return;
      bytes += chunk.length;
      if (bytes > NPM_AUDIT_OUTPUT_MAX_BYTES) {
        overflow = true;
        chunks.length = 0;
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr = (stderr + chunk.toString()).slice(0, 4096);
    });
    child.once('error', (err) => finish({ ok: false, detail: err.message }));
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (overflow) {
        return finish({
          ok: false,
          detail: `npm audit printed more than ${NPM_AUDIT_OUTPUT_MAX_BYTES} bytes`,
        });
      }
      if (signal === 'SIGKILL') {
        return finish({
          ok: false,
          detail: `npm audit took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped`,
        });
      }
      const stdout = Buffer.concat(chunks).toString('utf-8');
      if (stdout.trim()) return finish({ ok: true, stdout });
      finish({ ok: false, detail: stderr.trim() || `npm audit exited with code ${code}` });
    });
  });
}
