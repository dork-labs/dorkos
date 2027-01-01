/**
 * How a credentialed eval reaches a model.
 *
 * The question this module answers is **"can the runtime actually reach a
 * model?"**, not "is one particular environment variable set?". Those are not the
 * same question, and treating them as the same is what kept the credentialed
 * tiers from running on a developer's own machine: `claude` is on `PATH` and
 * signed in there, which is exactly how every DorkOS agent reaches a model every
 * day, and no API key is involved.
 *
 * Three sources, in this order:
 *
 * 1. `ANTHROPIC_API_KEY` — what CI dispatches with. Billed to the Anthropic API
 *    account that owns the key.
 * 2. `CLAUDE_CODE_OAUTH_TOKEN` — a long-lived token from `claude setup-token`.
 *    Billed to the Claude subscription that made it. **The name is pinned here on
 *    purpose.** An earlier version of the eval workflow let the caller name which
 *    secret to read, which meant a dispatcher could point the run at any secret in
 *    the repo and have it shipped to a third party as an auth header. Never
 *    reintroduce a "which secret?" input; add a new pinned name instead.
 * 3. The `claude` CLI signed in on this machine — the default for local runs, and
 *    the reason a developer needs no setup beyond being signed in. Billed to that
 *    developer's own Claude subscription.
 *
 * ## Portable vs inherited, which is what the docker tier turns on
 *
 * Sources 1 and 2 are values, so they can be handed to anything, including a
 * container. Source 3 is not a value at all: it is a sign-in stored in the host
 * keychain (or `~/.claude`), and the only reason it works for an eval is that the
 * child-process launcher inherits `PATH` and `HOME` from the runner.
 *
 * The docker launcher deliberately does NOT inherit the host environment. Its
 * curated env is the containment property (ADR 260725-133222): no host
 * credentials, no host home, one bind mount. So the docker tier can use a
 * portable credential and cannot use the local sign-in, and the fix is never to
 * mount host credentials into a container that runs model-driven code.
 *
 * ## Two more sources, for different bills entirely
 *
 * {@link resolvePaidProviderCredential} answers a separate question: **may this
 * run spend outside a Claude subscription, and with what?** It is kept apart
 * from the three above rather than appended to them, because the three are all
 * ways of reaching Anthropic — and any of them can be true on a developer
 * machine by accident. These bill somebody else's account and therefore need TWO
 * deliberate acts each: the flag AND the key. Never fold them into the ladder
 * above; a tier that can be armed by a stray environment variable is not gated.
 *
 * There are two such paths, one per bill, and {@link paidPathFor} says which one
 * a run reaches: OpenRouter (the `real-provider` tier, `--runtime opencode`, or
 * any named provider) and Codex (`--runtime codex`, which bills OpenAI). They
 * are separate gates rather than one, because a person who typed
 * `--runtime codex` must be told to set `CODEX_API_KEY` — naming the other
 * path's key would send them to the wrong account entirely.
 *
 * ## Fail-closed
 *
 * When no source resolves, the caller must report a runner **error**. A missing
 * credential is never a pass. This module reports "nothing resolved" and supplies
 * the message; {@link runEval} is what refuses to run.
 *
 * ## What is deliberately NOT here
 *
 * The pinned variable NAMES and the two label/billing helpers live in `types.ts`.
 * Resolving a credential means shelling out to the `claude` binary, and
 * `report/summary.ts` needs those helpers to print two lines. Keeping them here
 * would drag the auth probe into the reporting path for nothing.
 *
 * @module evals/runner/credentials
 */
import { hasLocalClaudeLogin } from '@dorkos/server/services/runtimes/claude-code/auth-probe';
import {
  API_KEY_VAR,
  CODEX_API_KEY_VAR,
  OAUTH_TOKEN_VAR,
  OPENROUTER_API_KEY_VAR,
  PAID_CODEX_OPT_IN_VAR,
  PAID_PROVIDER_OPT_IN_VAR,
  type CredentialSource,
} from '../types.js';

/** A resolved way for a credentialed eval to reach a model. */
export interface ModelCredential {
  /** Which of the three sources answered. */
  source: CredentialSource;
  /**
   * Environment the launched server needs in order to use this credential.
   * Empty for the local sign-in, which travels as inherited `PATH` + `HOME`
   * rather than as a value.
   */
  env: Record<string, string>;
  /**
   * True when the credential is a value that can be handed to an isolated
   * environment (a container). False for the local sign-in, which only the
   * env-inheriting child-process tier can use.
   */
  portable: boolean;
}

/** Injectable seams so the resolver can be tested without a real CLI or a real key. */
export interface ResolveCredentialDeps {
  /** Environment to read the two pinned variables from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Probe for the machine's `claude` sign-in. Defaults to the shared runtime probe. */
  probeLocalLogin?: () => Promise<boolean>;
}

/** Read a pinned variable, treating an empty or whitespace-only value as unset. */
function readVar(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name];
  return raw && raw.trim() !== '' ? raw : undefined;
}

/**
 * Resolve how this run will reach a model, in the documented precedence.
 *
 * The local-sign-in probe runs LAST and only when neither pinned variable is set,
 * so a run that already has a key never pays for a subprocess.
 *
 * @param deps - Injectable env + probe seams; both default to the real ones.
 * @returns The resolved credential, or `undefined` when no source answered.
 */
export async function resolveModelCredential(
  deps: ResolveCredentialDeps = {}
): Promise<ModelCredential | undefined> {
  const env =
    deps.env ??
    // eslint-disable-next-line no-restricted-syntax -- the credentialed tier's model credential is a CI/runner secret read once here (the harness env carve-out pattern), not an app config value.
    process.env;

  const apiKey = readVar(env, API_KEY_VAR);
  if (apiKey) {
    return { source: 'anthropic-api-key', env: { [API_KEY_VAR]: apiKey }, portable: true };
  }

  const oauthToken = readVar(env, OAUTH_TOKEN_VAR);
  if (oauthToken) {
    return {
      source: 'claude-oauth-token',
      env: { [OAUTH_TOKEN_VAR]: oauthToken },
      portable: true,
    };
  }

  const probe = deps.probeLocalLogin ?? hasLocalClaudeLogin;
  if (await probe()) {
    return { source: 'local-claude-login', env: {}, portable: false };
  }

  return undefined;
}

/**
 * The message a run gets when nothing resolved. Names every way to fix it, in
 * the order the resolver tries them, because "set ANTHROPIC_API_KEY" alone sent
 * developers looking for a key they did not need.
 *
 * @param tier - The tier that was requested.
 * @returns The runner-error message.
 */
export function noCredentialMessage(tier: string): string {
  return (
    `Tier '${tier}' needs a way to reach a model, and none was found. Any one of these fixes it:\n` +
    `  1. sign in on this machine: run \`claude auth login\` (the local default, and it spends against your own Claude subscription)\n` +
    `  2. set ${OAUTH_TOKEN_VAR} to a token from \`claude setup-token\`\n` +
    `  3. set ${API_KEY_VAR} to an Anthropic API key`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The paid external-provider tier (`real-provider`)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A paid path a run can reach: which account gets billed, and therefore which
 * flag+key pair gates it.
 *
 * One per BILL, never one per tier or per runtime. `openrouter` is reached by
 * the `real-provider` tier, by `--runtime opencode` (the only runtime that
 * fronts arbitrary providers — ADR-0308 + ADR-0315) and by any run that names a
 * provider. `codex` is reached by `--runtime codex`, which bills OpenAI: the
 * sandbox pins `CODEX_HOME` to an empty directory, so the operator's ChatGPT
 * login is invisible and the only way in is a forwarded key.
 */
export type PaidPath = 'openrouter' | 'codex';

/** The pinned pair, the credential, and the words a refusal uses, for one path. */
interface PaidPathSpec {
  /** The deliberate-act flag this path needs. */
  optInVar: string;
  /** The pinned key variable this path reads. */
  keyVar: string;
  /** The source a resolved credential on this path records. */
  source: CredentialSource;
  /** Whose account pays, in the words the refusal says it in. */
  bill: string;
  /** What the run has to reach over the network, for the docker refusal. */
  reaches: string;
}

/**
 * Every paid path, with its pinned pair. The names are LITERALS here, never
 * caller input, for the reason the module docstring gives: a run that let its
 * caller name which secret to read could be pointed at any secret on the machine
 * and have it shipped to a third party as an auth header. A new paid path is a
 * new entry here plus an arm in {@link paidPathFor} — never a new parameter.
 */
const PAID_PATHS: Record<PaidPath, PaidPathSpec> = {
  openrouter: {
    optInVar: PAID_PROVIDER_OPT_IN_VAR,
    keyVar: OPENROUTER_API_KEY_VAR,
    source: 'openrouter-api-key',
    bill: 'an OpenRouter account',
    reaches: 'openrouter.ai',
  },
  codex: {
    optInVar: PAID_CODEX_OPT_IN_VAR,
    keyVar: CODEX_API_KEY_VAR,
    source: 'codex-api-key',
    bill: 'an OpenAI account',
    reaches: "OpenAI's API",
  },
};

/**
 * Whether somebody DECIDED to spend on each paid path, in this process.
 *
 * Read ONCE, at module scope, and that is the entire defense. A `vi.stubEnv` in
 * some other file cannot blank it afterwards, and a lazily-read flag would be
 * exactly the kind of thing a helper could flip on the way to a turn. It is the
 * same shape as `DORKOS_EVALS_CREDENTIALED` in
 * `runner/__tests__/harness-server.test.ts`, for the same reason.
 */
const PAID_OPT_IN: Record<PaidPath, boolean> = {
  // eslint-disable-next-line no-restricted-syntax -- the opt-in flag IS the spend gate; reading it here (once, at module scope) is what makes it un-stubbable.
  openrouter: process.env[PAID_PROVIDER_OPT_IN_VAR] === '1',
  // eslint-disable-next-line no-restricted-syntax -- same gate, same reason, for the path that bills OpenAI.
  codex: process.env[PAID_CODEX_OPT_IN_VAR] === '1',
};

/**
 * WHICH paid path this run reaches, or `null` when it reaches none — the one
 * question the spend gate may key on.
 *
 * **It deliberately does not ask about the tier.** Keying the gate on
 * `tier === 'real-provider'` was a hole, and the exact command that walked
 * through it is worth keeping written down:
 *
 * ```
 * pnpm evals -- --suite chat --tier claude-code-cheap \
 *   --runtime opencode --model openrouter/qwen/qwen3.7-flash
 * ```
 *
 * That reached OpenRouter and spent real money with `DORKOS_EVALS_PAID_PROVIDER`
 * never set, because `--runtime` carried no tier restriction: `run-suite` left
 * `provider` undefined on a cheap tier, `harness-server` defaulted it back to
 * `openrouter`, the sandbox config got a `providers.openrouter` reference, and
 * the launcher's `...process.env` carried an exported key into the sidecar. The
 * run then recorded `credentialSource: 'anthropic-…'`, so it named the wrong
 * bill on the way out.
 *
 * So the rule is the money, not the label: an OpenCode boot always names an
 * external provider, any run that names a provider at all is asking to spend
 * somebody's provider account, and a Codex run bills OpenAI. All three arms
 * gate. A future runtime that fronts providers must be added here in the same
 * breath as its adapter.
 *
 * It answers WHICH rather than merely whether, because the two paths bill
 * different accounts and the refusal has to name the right key. Codex is
 * checked first: it fronts no providers of its own (no Codex provider knob
 * exists), so a `--runtime codex` run spends at OpenAI whatever sits beside it.
 *
 * @param tier - The tier the run booted.
 * @param runtime - The agent runtime the run resolved, if any.
 * @param provider - The provider the run resolved, if any.
 * @returns The paid path this run reaches, or `null` when it reaches none.
 */
export function paidPathFor(
  tier: string,
  runtime: string | undefined,
  provider: string | undefined
): PaidPath | null {
  if (runtime === 'codex') return 'codex';
  if (tier === 'real-provider' || runtime === 'opencode' || provider !== undefined) {
    return 'openrouter';
  }
  return null;
}

/** Injectable seams for {@link resolvePaidProviderCredential}. */
export interface ResolvePaidProviderDeps {
  /** Environment to read the path's pinned key variable from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * Whether the deliberate-act flag is set. Defaults to the module-scope read
   * for the path, which is the real gate — this seam exists so the unit tests
   * can exercise all four squares of the (flag × key) truth table without
   * setting a real one.
   */
  optIn?: boolean;
}

/** Why a paid run may not spend, or the credential that lets it. */
export type PaidProviderGate =
  /** Both deliberate acts are present; here is the credential to boot with. */
  | { ok: true; credential: ModelCredential }
  /**
   * Nobody asked to spend. The run must STOP before it boots anything — this is
   * not a case-level failure, because no case was ever attempted.
   */
  | { ok: false; reason: 'no-opt-in'; message: string }
  /**
   * Somebody asked to spend and gave the runner nothing to spend with. This is a
   * runner ERROR per case, never a pass and never a quiet skip: a run that claims
   * to cover the paid tier and silently covered nothing is the worst outcome
   * available here.
   */
  | { ok: false; reason: 'no-key'; message: string };

/**
 * Decide whether this run may reach the given PAID path, and with what.
 *
 * Two independent deliberate acts, BOTH required, and the order of the checks is
 * the policy: the flag is asked for first, so a machine that merely has a key
 * exported never even reaches the question of whether the key is good. A key
 * alone is not a person asking to spend money.
 *
 * @param path - The paid path this run reaches ({@link paidPathFor}).
 * @param deps - Injectable env + opt-in seams; both default to the real ones.
 * @returns The credential, or the refusal and why.
 */
export function resolvePaidProviderCredential(
  path: PaidPath,
  deps: ResolvePaidProviderDeps = {}
): PaidProviderGate {
  const spec = PAID_PATHS[path];
  const optIn = deps.optIn ?? PAID_OPT_IN[path];
  if (!optIn) {
    return { ok: false, reason: 'no-opt-in', message: paidProviderOptInMessage(path) };
  }

  const env =
    deps.env ??
    // eslint-disable-next-line no-restricted-syntax -- the paid path's key is a runner secret read once here (the harness env carve-out pattern), not an app config value.
    process.env;
  const key = readVar(env, spec.keyVar);
  if (!key) {
    return { ok: false, reason: 'no-key', message: paidProviderNoKeyMessage(path) };
  }

  return {
    ok: true,
    credential: {
      source: spec.source,
      env: { [spec.keyVar]: key },
      portable: true,
    },
  };
}

/**
 * Check the suite's cached choice against the current paid gate. A case may
 * supply server switches, but it cannot select a different billing key.
 * Windows treats environment names as case-insensitive on launch.
 */
export function paidCaseConflict(
  path: PaidPath,
  approved: ModelCredential,
  cached: ModelCredential | undefined,
  serverEnv: Record<string, string>
): string | undefined {
  const { keyVar, source } = PAID_PATHS[path];
  if (
    cached &&
    (!cached.portable || cached.source !== source || cached.env[keyVar] !== approved.env[keyVar])
  ) {
    return 'The paid eval credential changed. Check the account and start a new run.';
  }
  const names = Object.keys(serverEnv).map((name) => name.toUpperCase());
  if (Object.values(PAID_PATHS).some((spec) => names.includes(spec.keyVar))) {
    return 'Remove billing keys from the case environment. The run supplies the approved key.';
  }
}

/**
 * The message a paid run gets when nobody set the opt-in flag. Says plainly that
 * the run spends real money outside any Claude subscription, so the person
 * reading it can decide rather than guess.
 *
 * Deliberately says nothing about the TIER: the gate keys on what the run
 * reaches ({@link paidPathFor}), and a message naming `real-provider` would read
 * as a non-sequitur to somebody who typed `--tier claude-code-cheap --runtime
 * opencode` — the exact command this gate exists to stop.
 *
 * It names the pair for the PATH, and only that pair. Telling somebody who typed
 * `--runtime codex` to set an OpenRouter key would send them to an account that
 * will never be billed for this run.
 *
 * @param path - The paid path the run reaches.
 * @returns The refusal message.
 */
export function paidProviderOptInMessage(path: PaidPath): string {
  const spec = PAID_PATHS[path];
  return (
    `This run would spend real money on ${spec.bill}, so it needs you to say so: set ` +
    `${spec.optInVar}=1 alongside ${spec.keyVar}.\n` +
    `A key on its own is deliberately not enough — plenty of people leave one exported, and ` +
    `having a key is not the same as deciding to spend. Nothing ran and nothing was billed.\n` +
    `This is about what the run REACHES, not which --tier you typed: --runtime opencode, ` +
    `--runtime codex and --provider each spend on somebody's account whatever tier is beside them.`
  );
}

/**
 * The message a paid run gets when the flag is set and no key is present. This
 * one is a runner ERROR rather than a stop-before-starting: the person asked for
 * a paid run, so silence would look like coverage.
 *
 * @param path - The paid path the run reaches.
 * @returns The runner-error message.
 */
export function paidProviderNoKeyMessage(path: PaidPath): string {
  const spec = PAID_PATHS[path];
  return (
    `This run was armed to spend with ${spec.optInVar}=1, but ` +
    `${spec.keyVar} is not set, so there is nothing to reach a model with. ` +
    `Set it to a key for ${spec.bill}. This is reported as an error rather than a skip on ` +
    `purpose: a run that claims to have covered these cases must never report a pass it did ` +
    `not earn.`
  );
}

/**
 * The message a paid run gets when it is asked for the docker isolation tier.
 *
 * The docker tier's containers have NO network by design (ADR 260725-133222),
 * and a paid path's whole job is to reach somebody else's API. Refused loudly
 * rather than degraded quietly, because a silent fall back to child-process
 * would give an operator who asked for containment a turn that ran on the bare
 * host.
 *
 * @param path - The paid path the run reaches.
 * @returns The runner-error message.
 */
export function paidProviderRefusesDockerMessage(path: PaidPath): string {
  const spec = PAID_PATHS[path];
  return (
    'A run that reaches a paid provider cannot use the docker isolation tier: eval containers have no ' +
    'network at all (that is the containment they exist to provide), and this run has to reach ' +
    `${spec.reaches}. Run it with \`--isolation child-process\`, which is what it uses by default.`
  );
}

/**
 * The message a docker-tier run gets when the only credential available is the
 * local sign-in. The container is sealed off from the host home on purpose, so
 * the fix is a portable credential or a different isolation tier, never mounting
 * host credentials into a container that runs model-driven code.
 *
 * @returns The runner-error message.
 */
export function dockerNeedsPortableCredentialMessage(): string {
  return (
    'The docker isolation tier needs a credential it can pass into the container, and the only ' +
    `one available is the Claude sign-in on this machine. Set ${API_KEY_VAR} or ` +
    `${OAUTH_TOKEN_VAR}, or run with \`--isolation child-process\` to use your local sign-in. ` +
    'The container is cut off from your home folder and your host credentials on purpose, so ' +
    'handing them to it would undo the containment the docker tier exists to provide.'
  );
}
