/**
 * `alarm-health`: which alarms are switched off, waiting for approval, or have
 * stopped running (DOR-5647). An alarm that is off says nothing, which reads
 * exactly like an alarm with nothing to say; this lists the difference.
 *
 * Inventory, so a new alarm cannot be missed:
 *   - every workflow in `.github/workflows/` with `on.schedule`, read from the files;
 *   - `ci/alarms.yaml`, the alarms outside GitHub (DorkOS schedules).
 *
 * State: GitHub's `actions/workflows` (`state`) and each scheduled workflow's
 * newest `schedule` run; DorkOS's `tasks_list`, exported to a file.
 *
 * Output, one fixed-shape line per finding, sorted, then a count. A source it
 * cannot read counts every alarm in it as unknown, which is a finding too: it
 * never prints an all-clear it cannot back.
 */
import { readFileSync } from 'node:fs';
import type { Io } from './cli.ts';
import type { Deps } from './commands.ts';
import { formatFindings } from './finding.ts';
import { createGh, type Gh } from './gh.ts';
import { nextFire, parseCron, type Cron } from './cron.ts';
import { loadHandFiles } from './load.ts';
import { ALARM_NAME_RE, SchedulesExportSchema, type Alarms, type ScheduleRow } from './schemas.ts';
import { loadWorkflows, type WorkflowModel } from './workflows.ts';

const HOUR = 3_600_000;
/**
 * Slack on top of one interval before an alarm reads as stale. GitHub runs
 * sub-hourly crons only every 4-9.5 h under load (release-window-refresh,
 * every 15 min, Dec 21-23), so a GitHub schedule gets 12 h; that lateness itself is
 * `tracked.cron-start-gap`, not this report's job. DorkOS fires on time: 6 h.
 */
const SLACK_MS = { github: 12 * HOUR, dorkos: 6 * HOUR } as const;

/** One alarm the inventory found. */
interface AlarmEntry {
  name: string;
  owner: string;
  source: 'github' | 'dorkos';
  /** For a workflow: its repo-relative path, which `actions/workflows` matches on. */
  path?: string;
  crons: string[];
  intervalMinutes?: number;
}

/** What the DorkOS half has to go on. */
type SchedulesInput =
  { kind: 'none' } | { kind: 'unreadable' } | { kind: 'ok'; schedules: readonly ScheduleRow[] };

/** The command's result. */
interface AlarmHealthResult {
  lines: string[];
  off: number;
  pending: number;
  stale: number;
  unknown: number;
  total: number;
}

/** A name or owner safe to print in the digest; anything else is `<unnamed>`. */
function safeName(s: string | undefined): string {
  return s !== undefined && ALARM_NAME_RE.test(s) ? s : '<unnamed>';
}

/** `3d 4h`, `5h`, `40m`. */
function humanAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return `${h}h`;
  return `${minutes}m`;
}

/**
 * Every alarm: scheduled workflows from the files, then `ci/alarms.yaml`.
 *
 * @param workflows - The loaded workflows.
 * @param alarms - `ci/alarms.yaml`, when the config names one.
 */
function alarmInventory(
  workflows: readonly WorkflowModel[],
  alarms: Alarms | undefined
): AlarmEntry[] {
  const owners = alarms?.workflow_owners ?? {};
  const fallback = alarms?.default_owner ?? 'ci-steward';
  const out: AlarmEntry[] = [];
  for (const wf of workflows) {
    const crons = wf.triggers.get('schedule')?.crons ?? [];
    if (crons.length === 0) continue;
    out.push({
      name: wf.stem,
      owner: owners[wf.file] ?? fallback,
      source: 'github',
      path: wf.path,
      crons,
    });
  }
  for (const a of alarms?.alarms ?? [])
    out.push({
      name: a.name,
      owner: a.owner,
      source: 'dorkos',
      crons: a.cron ? [a.cron] : [],
      intervalMinutes: a.expected_interval_minutes,
    });
  return out;
}

function time(s: string | null | undefined): Date | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

/**
 * When an alarm that last ran (or was created) at `from` becomes stale, and
 * the interval it is expected at. With a cron: one interval past its next
 * slot after `from`, and at least 6 h past it; so a weekday cron's last Friday
 * run is due Monday and stale only once Monday's slot is a day overdue. With
 * a fixed interval: past both 2 x interval and interval + 6 h.
 */
function staleRule(
  from: Date,
  crons: readonly string[],
  intervalMinutes: number | undefined,
  slackMs: number
): { deadline: number; intervalMs: number } | null {
  const parsed = crons.map(parseCron).filter((c): c is Cron => c !== null);
  if (parsed.length > 0 && parsed.length === crons.length) {
    const n1 = nextFire(parsed, from);
    const n2 = n1 && nextFire(parsed, n1);
    if (n1 && n2) {
      const intervalMs = n2.getTime() - n1.getTime();
      return { deadline: n1.getTime() + Math.max(intervalMs, slackMs), intervalMs };
    }
  }
  if (intervalMinutes === undefined) return null;
  const intervalMs = intervalMinutes * 60_000;
  return { deadline: from.getTime() + Math.max(2 * intervalMs, intervalMs + slackMs), intervalMs };
}

const ORDER = ['OFF', 'PENDING', 'STALE', 'MISSING', 'UNKNOWN'] as const;
type Kind = (typeof ORDER)[number];
interface Line {
  kind: Kind;
  name: string;
  text: string;
}

interface GhWorkflow {
  id: number;
  path: string;
  state: string;
  created_at?: string;
  updated_at?: string;
}

function listWorkflows(gh: Gh, repo: string): GhWorkflow[] {
  const out: GhWorkflow[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = gh.rest(`repos/${repo}/actions/workflows?per_page=100&page=${page}`) as {
      total_count?: number;
      workflows?: GhWorkflow[];
    };
    const got = r.workflows ?? [];
    out.push(...got);
    if (got.length < 100 || out.length >= (r.total_count ?? 0)) return out;
  }
  return out;
}

/**
 * Judge every alarm. A whole source that cannot be read prints one
 * `<source>: unknown (...)` line and counts each of its alarms as unknown.
 *
 * @param opts - The workflows, `ci/alarms.yaml`, the repo, a GitHub client
 *   factory, the DorkOS export and the clock.
 */
function alarmHealth(opts: {
  workflows: readonly WorkflowModel[];
  alarms: Alarms | undefined;
  repo: string;
  gh: () => Gh;
  schedules: SchedulesInput;
  now: Date;
  /** Where a source's error detail goes (stderr); never the report lines. */
  warn?: (s: string) => void;
}): AlarmHealthResult {
  const { now } = opts;
  const inventory = alarmInventory(opts.workflows, opts.alarms);
  const head: string[] = [];
  const lines: Line[] = [];
  const add = (kind: Kind, a: AlarmEntry, rest: string) => {
    const name = safeName(a.name);
    lines.push({ kind, name, text: `${kind} ${name} (${safeName(a.owner)}) ${rest}` });
  };
  const ageSince = (d: Date | null) =>
    d ? `for ${humanAge(now.getTime() - d.getTime())}` : 'for an unknown time';
  const judgeRun = (a: AlarmEntry, from: Date | null, crons: readonly string[]) => {
    if (!from) return add('UNKNOWN', a, 'has no run or creation time to judge from');
    const rule = staleRule(from, crons, a.intervalMinutes, SLACK_MS[a.source]);
    if (!rule) return add('UNKNOWN', a, 'has no schedule this reader understands');
    if (now.getTime() > rule.deadline)
      add(
        'STALE',
        a,
        `last ran ${humanAge(now.getTime() - from.getTime())} ago, expected every ${humanAge(rule.intervalMs)}`
      );
  };

  const github = inventory.filter((a) => a.source === 'github');
  if (github.length > 0) {
    let gh: Gh | null = null;
    let listed: GhWorkflow[] | null = null;
    try {
      gh = opts.gh();
      listed = listWorkflows(gh, opts.repo);
    } catch (e) {
      opts.warn?.(`alarm-health: GitHub: ${e instanceof Error ? e.message : String(e)}\n`);
    }
    if (!gh || !listed) {
      head.push('github workflows: unknown (unreadable)');
      for (const a of github) lines.push({ kind: 'UNKNOWN', name: safeName(a.name), text: '' });
    } else {
      const byPath = new Map(listed.map((w) => [w.path, w]));
      for (const a of github) {
        const w = byPath.get(a.path!);
        if (!w) {
          add('UNKNOWN', a, "is not in GitHub's workflow list");
          continue;
        }
        if (w.state.startsWith('disabled')) {
          add('OFF', a, ageSince(time(w.updated_at)));
          continue;
        }
        if (w.state !== 'active') {
          add('UNKNOWN', a, 'has a workflow state this reader does not know');
          continue;
        }
        let last: Date | null;
        try {
          const r = gh.rest(
            `repos/${opts.repo}/actions/workflows/${w.id}/runs?event=schedule&per_page=1`
          ) as { workflow_runs?: { created_at?: string }[] };
          last = time(r.workflow_runs?.[0]?.created_at);
        } catch (e) {
          opts.warn?.(
            `alarm-health: GitHub runs of ${a.path}: ${e instanceof Error ? e.message : String(e)}\n`
          );
          add('UNKNOWN', a, 'newest scheduled run unreadable');
          continue;
        }
        judgeRun(a, last ?? time(w.created_at), a.crons);
      }
    }
  }

  const dorkos = inventory.filter((a) => a.source === 'dorkos');
  if (dorkos.length > 0) {
    const s = opts.schedules;
    if (s.kind !== 'ok') {
      head.push(
        `dorkos schedules: unknown (${s.kind === 'none' ? 'no export' : 'export unreadable'})`
      );
      for (const a of dorkos) lines.push({ kind: 'UNKNOWN', name: safeName(a.name), text: '' });
    } else {
      for (const a of dorkos) {
        const rows = s.schedules.filter((r) => r.name === a.name);
        if (rows.length === 0) {
          lines.push({
            kind: 'MISSING',
            name: safeName(a.name),
            text: `MISSING ${safeName(a.name)} (${safeName(a.owner)}): not in the schedules export`,
          });
          continue;
        }
        // Two agents can hold a schedule of the same name: judge the live one.
        const row = rows.find((r) => r.enabled !== false && r.status === 'active') ?? rows[0]!;
        if (row.enabled === false) add('OFF', a, ageSince(time(row.updatedAt)));
        else if (row.status === 'pending_approval')
          add('PENDING', a, ageSince(time(row.updatedAt)));
        else if (row.status !== undefined && row.status !== 'active')
          add('OFF', a, ageSince(time(row.updatedAt)));
        else
          judgeRun(
            a,
            time(row.lastRunAt) ?? time(row.createdAt) ?? time(row.updatedAt),
            row.cron ? [row.cron] : a.crons
          );
      }
    }
  }

  lines.sort(
    (x, y) =>
      ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) ||
      (x.name < y.name ? -1 : x.name > y.name ? 1 : 0)
  );
  const n = (k: Kind) => lines.filter((l) => l.kind === k).length;
  const result = {
    off: n('OFF'),
    pending: n('PENDING'),
    stale: n('STALE'),
    unknown: n('UNKNOWN') + n('MISSING'),
    total: inventory.length,
  };
  return {
    ...result,
    lines: [
      ...head,
      ...lines.flatMap((l) => (l.text ? [l.text] : [])),
      `alarm-health: ${result.off} off, ${result.pending} pending, ${result.stale} stale, ${result.unknown} unknown of ${result.total} alarms`,
    ],
  };
}

function readSchedules(file: string | undefined, io: Io): SchedulesInput {
  if (file === undefined) return { kind: 'none' };
  try {
    const parsed = SchedulesExportSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (parsed.success) return { kind: 'ok', schedules: parsed.data.schedules };
    io.err(`alarm-health: ${file} is not a tasks_list export\n`);
  } catch (e) {
    io.err(`alarm-health: ${file}: ${e instanceof Error ? e.message : String(e)}\n`);
  }
  return { kind: 'unreadable' };
}

/**
 * The `alarm-health` command: exit 0 when every alarm is healthy, 1 when any
 * is off, pending, stale or unknown, the way `cli.ts` reports findings.
 *
 * @param root - Repo root.
 * @param io - Where the report goes.
 * @param now - The clock.
 * @param schedules - The `--schedules` export file, if given.
 * @param deps - GitHub access (tests inject a fake).
 */
export function alarmHealthMain(
  root: string,
  io: Io,
  now: Date,
  schedules: string | undefined,
  deps: Deps
): number {
  const { files, findings } = loadHandFiles(root);
  if (!files || findings.length) {
    io.err(formatFindings('alarm-health', findings));
    return 1;
  }
  const r = alarmHealth({
    workflows: loadWorkflows(root, files.config.workflows_dir, () => undefined),
    alarms: files.alarms,
    repo: files.config.github_repo,
    gh: () => (deps.gh ?? ((budget) => createGh({ budget })))(files.config.collect.api_budget),
    schedules: readSchedules(schedules, io),
    now,
    warn: io.err,
  });
  io.out(r.lines.join('\n') + '\n');
  return r.off + r.pending + r.stale + r.unknown > 0 ? 1 : 0;
}
