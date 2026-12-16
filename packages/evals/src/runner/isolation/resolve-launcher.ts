/**
 * Isolation-tier RESOLUTION: turn a `--isolation` request (plus each case's own
 * preference) into a concrete {@link IsolationLauncher}, degrading gracefully
 * when docker is unavailable (spec `agent-trust`, task 3.4).
 *
 * The rule, in one line: **docker is used when it is asked for AND it works;
 * otherwise the run continues on the child-process tier with a clear message.**
 * A missing daemon, a missing image, or a credential a container cannot be given
 * is never a hard failure under `auto` — a machine without any of those must
 * still run the whole suite, just less hardened.
 *
 * Two things can ask for docker:
 * - the operator, with `--isolation docker` (an explicit request: if docker is
 *   unavailable the run still proceeds, but the message says so loudly);
 * - a CASE, with `preferDocker: true` — the destructive-scenario evals and the
 *   marketplace install case, whose turns actually execute tools and mutate a
 *   filesystem. Under the default `--isolation auto` these opt INTO a container
 *   when one is available, and silently fall back when it is not.
 *
 * Availability is probed ONCE per run and memoized: `docker version` +
 * `docker image inspect` cost a subprocess each, and a suite re-probing per eval
 * would add seconds for no new information.
 *
 * The probe verdict is deliberately NOT readable from here. What matters
 * downstream is not what docker could have done but what each eval ACTUALLY ran
 * inside, which `runEval` records per case on `EvalResult.isolation` and the
 * summary table prints — a durable, per-case fact rather than a run-level guess.
 *
 * @module evals/runner/isolation/resolve-launcher
 */
import type { IsolationLauncher } from './types.js';
import { onInterrupt } from '../interrupt.js';
import {
  selectCurrentDockerEndpoint,
  type selectDockerEndpoint,
} from './selected-docker-endpoint.js';
import { captureDockerCliEnginePlan } from './selected-docker-engine-wire.js';
import type { SelectedDockerLaunch } from './selected-docker-launcher.js';
import { ChildProcessLauncher } from './child-process-launcher.js';
import {
  DockerLauncher,
  ensureDockerAvailable,
  resolveEvalImage,
  type DockerAvailability,
  type DockerCli,
} from './docker-launcher.js';

/**
 * The isolation tiers an operator can request with `--isolation`.
 *
 * - `auto` (default): use docker for cases that ask for it (`preferDocker`) when
 *   docker works; everything else runs child-process.
 * - `child-process`: never use docker, even for `preferDocker` cases.
 * - `docker`: use docker for EVERY credentialed eval, degrading with a message
 *   when it is unavailable.
 */
export const ISOLATION_TIERS = ['auto', 'child-process', 'docker'] as const;

/** An isolation tier request. One of {@link ISOLATION_TIERS}. */
export type IsolationTier = (typeof ISOLATION_TIERS)[number];

/** Parse a `--isolation` value, falling back to `auto` for an unknown/absent one. */
export function parseIsolationTier(value: string | undefined): IsolationTier {
  return (ISOLATION_TIERS as readonly string[]).includes(value ?? '')
    ? (value as IsolationTier)
    : 'auto';
}

/** Options for {@link createLauncherResolver}. */
export interface LauncherResolverOptions {
  /** The requested tier (from `--isolation`). Defaults to `auto`. */
  isolation?: IsolationTier;
  /** The docker CLI seam, for tests. Defaults to the real `docker` binary. */
  docker?: DockerCli;
  /** A run that already admitted a selected local Docker endpoint. */
  selected?: Pick<SelectedDockerLaunch, 'endpoint' | 'main' | 'runId' | 'localCli' | 'cliPlan'>;
  /** Select the existing Docker context after a case requires Docker. */
  selectEndpoint?: typeof selectDockerEndpoint;
  /** Run id stamped onto eval containers, so a run's strays are greppable. */
  runId?: string;
  /** Sink for the one-time availability notice. Defaults to `process.stderr`. */
  notify?: (message: string) => void;
  /**
   * Whether the run's model credential is a value a container can be given (an
   * API key or a subscription token) rather than the `claude` sign-in on this
   * machine, which a container cannot see. Defaults to true.
   *
   * A non-portable credential makes docker UNUSABLE, so under `auto` this
   * declines it the same way a missing daemon does — otherwise having docker
   * installed would make an ordinary local run FAIL where a machine without
   * docker succeeds. Under an explicit `--isolation docker` the launcher is
   * still returned, so `runEval` refuses with the actionable message rather than
   * quietly running a destructive turn outside a container the operator asked
   * for by name.
   */
  credentialIsPortable?: boolean;
}

/**
 * Resolves the launcher for each eval, probing docker at most once per run.
 * Returned by {@link createLauncherResolver}.
 */
export interface LauncherResolver {
  /**
   * The launcher for one case, or `undefined` to use the harness default
   * (child-process). Probes docker on first use when the tier could need it.
   *
   * @param opts.preferDocker - The case asked for a container (a
   *   tool-executing/destructive case).
   * @returns The launcher to boot with, or `undefined` for the default tier.
   */
  forCase(opts: { preferDocker?: boolean }): Promise<IsolationLauncher | undefined>;
  /** Close the run's own Docker selection once every eval has joined. */
  close(): void;
}

/**
 * Build a per-run launcher resolver implementing the tier policy above.
 *
 * @param opts - Requested tier, docker seam, run id, notifier; see
 *   {@link LauncherResolverOptions}.
 * @returns The {@link LauncherResolver} for this run.
 */
export function createLauncherResolver(opts: LauncherResolverOptions = {}): LauncherResolver {
  const isolation = opts.isolation ?? 'auto';
  const notify =
    opts.notify ??
    ((message: string) => {
      process.stderr.write(`${message}\n`);
    });

  const credentialIsPortable = opts.credentialIsPortable ?? true;

  type Selection = NonNullable<LauncherResolverOptions['selected']>;
  let probe: Promise<{ verdict: DockerAvailability; selected?: Selection }> | undefined;
  let releaseInterrupt: (() => void) | undefined;
  let notified = false;
  let notifiedCredential = false;
  let closed = false;
  const main = new AbortController();

  async function admitDocker(): Promise<{ verdict: DockerAvailability; selected?: Selection }> {
    let selected = opts.selected;
    // Windows keeps its existing CLI path until its production custody adapter is proved.
    if (!selected && !opts.docker && process.platform !== 'win32') {
      const runId = opts.runId;
      if (!runId) throw new Error('Docker isolation needs an owning run.');
      releaseInterrupt = onInterrupt(async () => main.abort());
      try {
        const endpoint = await selectCurrentDockerEndpoint(main.signal, opts.selectEndpoint);
        const cliPlan = await captureDockerCliEnginePlan(endpoint, main.signal);
        main.signal.throwIfAborted();
        selected = { endpoint, runId, main: main.signal, cliPlan };
      } catch {
        main.signal.throwIfAborted();
        return {
          verdict: {
            available: false,
            image: resolveEvalImage(),
            reason: 'Could not select a Docker daemon.',
          },
        };
      }
    }
    return { verdict: await ensureDockerAvailable({ docker: opts.docker, selected }), selected };
  }

  /** Probe docker once per run and announce the verdict once. */
  const probeOnce = async () => {
    const admission = await (probe ??= admitDocker());
    const { verdict } = admission;
    if (!verdict.available && !notified) {
      notified = true;
      // An EXPLICIT `--isolation docker` deserves the loud reason; under `auto`
      // the fallback is expected on machines without docker, so keep it terse.
      notify(
        isolation === 'docker'
          ? `${verdict.reason} Falling back to the child-process tier for this run.`
          : `${verdict.reason} Cases preferring docker run on the child-process tier.`
      );
    }
    return admission;
  };

  return {
    async forCase({ preferDocker = false }) {
      if (closed) throw new Error('The eval run is closed.');
      main.signal.throwIfAborted();
      if (isolation === 'child-process') return undefined;
      if (isolation === 'auto' && !preferDocker) return undefined;

      if (!credentialIsPortable && isolation === 'auto') {
        if (!notifiedCredential) {
          notifiedCredential = true;
          notify(
            'This run reaches the model through the Claude sign-in on this machine, which a ' +
              'container cannot see. Cases preferring docker run on the child-process tier. Set ' +
              'ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN to containerize them.'
          );
        }
        return undefined;
      }

      // An explicit request with a local sign-in is refused by runEval before it boots.
      if (!credentialIsPortable) return new DockerLauncher({ docker: opts.docker });
      const { verdict, selected } = await probeOnce();
      main.signal.throwIfAborted();
      if (!verdict.available) return undefined;
      if (selected) {
        if (!verdict.selectedImage)
          throw new Error('Docker eval requires verified image admission.');
        return new DockerLauncher({
          image: verdict.selectedImage.imageId,
          selection: {
            ...selected,
            cliPlan: verdict.selectedImage.cliPlan,
            pin: verdict.selectedImage.pin,
          },
        });
      }
      return new DockerLauncher({
        image: verdict.image,
        ...(opts.docker ? { docker: opts.docker } : {}),
        ...(opts.runId ? { runId: opts.runId } : {}),
      });
    },
    close() {
      closed = true;
      main.abort();
      releaseInterrupt?.();
    },
  };
}

/** The default (non-docker) launcher, exported so callers can name the fallback. */
export { ChildProcessLauncher };
