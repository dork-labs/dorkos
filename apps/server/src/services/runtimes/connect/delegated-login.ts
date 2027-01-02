/**
 * Delegated vendor login — spawns a runtime's own CLI login flow terminal-free
 * and detects completion, so a user connects Claude or Codex without opening a
 * terminal (ADR-0318, effortless-runtime-switching T1, task 2.3b).
 *
 * DorkOS never reimplements a vendor's OAuth (Non-Goal; ToS-unverified). It
 * delegates to the vendor CLI's blessed login: `claude auth login` (Anthropic
 * browser sign-in) / `codex login` (ChatGPT sign-in). The child is spawned
 * without a controlling terminal; completion is detected from its exit code
 * (0 = signed in) and bounded by a hard timeout so a login the user never
 * finishes resolves to an honest `{ ok: false }` rather than blocking forever.
 *
 * This module also hosts {@link pipeSecretToChild}: the shared "write a secret to
 * a child's stdin, never its argv" primitive used by the Codex native-key path
 * (`codex login --with-api-key`, task 2.3a). Passing a secret on argv would leak
 * it into process listings and logs; stdin never does.
 *
 * Binary resolution reuses each adapter's own resolver (plain functions, not SDK
 * imports), so SDK confinement (Hard Rule #2) is unaffected.
 *
 * @module services/runtimes/connect/delegated-login
 */
import { childEnvironment } from '../shared/runtime-environment-config.js';
import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import type { DelegatedLoginResult } from '@dorkos/shared/runtime-connect';
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../lib/logger.js';
import { mayReadOsKeychain } from '../../../lib/keychain/os-keychain-policy.js';
import { endSigninWarnings, noteSigninRepaired } from '../../telemetry/index.js';
import { resolveCodexBinaryPath } from '../codex/check-dependencies.js';
import { resolveClaudeCliPath } from '../claude-code/sdk/sdk-utils.js';
import { claudeConfigDirEnv, resolveActiveClaudeRoot } from '../claude-code/claude-config-dir.js';
import { isCreditsClaudeRoot } from '../claude-code/credits-root.js';
import { readAccountLoginMetadata } from '../claude-code/accounts/account-login-metadata.js';
import { accountSigninPolicy, isNeverUseClaudeFolder } from '../../health/account-signin-policy.js';
import { openCodeRunsOnCredits } from '../opencode/credits-sidecar.js';
import { isAnthropicAddress } from './provider-address.js';
import { signinAccounts } from './signin-accounts.js';
import {
  StderrSample,
  classifyLoginFailure,
  loginFailureMessage,
  type LoginFailure,
  type LoginFailureInput,
  type LoginFailureReason,
} from './login-failure.js';

/** Injectable spawn seam (defaults to `node:child_process` spawn); tests pass a fake. */
export type SpawnFn = typeof nodeSpawn;

/** Upper bound on an interactive login — long enough for a browser sign-in, short enough to never hang. */
export const LOGIN_TIMEOUT_MS = 180_000;

/**
 * Delegated logins currently in flight, keyed by runtime type, with the account
 * each is signing in (`''` meaning "whichever account DorkOS runs new sessions
 * on").
 *
 * There is one vendor CLI and one browser flow per runtime, so two concurrent
 * `claude auth login` spawns fight over the same terminal-free sign-in and the
 * loser's window is orphaned. Nothing prevented that before: the sign-in used
 * to have a single entry point (Settings), but the inline error card (DOR-1651)
 * puts one on every hydrated auth-error row, times every open tab.
 *
 * Keyed by type rather than by type+account deliberately — the constraint is
 * the CLI, not the account. A second request for the SAME account joins the
 * attempt already running; one for a DIFFERENT account is refused honestly,
 * because handing it the in-flight promise would report a completed sign-in
 * for an account nobody signed into (the very bug DOR-1652 fixed, one rung up).
 */
const inFlightLogins = new Map<
  string,
  { target: string; promise: Promise<DelegatedLoginResult> }
>();

/** Upper bound on the non-interactive `codex login --with-api-key` write. */
export const APIKEY_APPLY_TIMEOUT_MS = 15_000;

/** A resolved vendor login invocation: an existing binary and its login argv. */
export interface LoginCommand {
  /** Absolute path to the vendor CLI binary. */
  binary: string;
  /** Argument vector that starts the vendor's login (no secret ever on argv). */
  args: string[];
  /**
   * Complete projected environment from the resolved runtime/login command.
   * Direct internal callers without a command environment receive the Codex
   * login profile; no path inherits the full server environment.
   */
  env?: NodeJS.ProcessEnv;
}

/** Resolution options for {@link resolveLoginCommand}. */
export interface ResolveLoginCommandOptions {
  /**
   * Pin the `claude-code` login to this account root instead of the account
   * DorkOS runs new sessions on. Intended consumer: DOR-1651 (inline sign-in
   * from a session's error card), which knows that session's actual bound
   * account and can pass a root that differs from the default. Callers
   * reaching this through {@link delegateRuntimeLogin} already have it
   * validated against {@link resolveClaudeRootSet}, and rejected outright —
   * never even reaching this function — for every runtime type other than
   * `claude-code`.
   */
  accountRoot?: string;
}

/**
 * Resolve the login invocation for a runtime type, or `null` when its binary
 * cannot be found (the caller surfaces an honest "install first" state).
 *
 * For `claude-code`, the spawn env pins `CLAUDE_CONFIG_DIR` to
 * `opts.accountRoot` — or, when omitted, to {@link resolveActiveClaudeRoot},
 * the account DorkOS runs a NEW session on. This is what makes "Fix sign-in"
 * re-authenticate the account DorkOS would actually use, rather than
 * whatever `CLAUDE_CONFIG_DIR` the server process happens to have inherited
 * (DOR-1652). `opts.accountRoot` targets a DIFFERENT, already-decided account
 * instead; its intended caller is DOR-1651 (inline sign-in from a session's
 * error card), which knows that session's actual bound account.
 *
 * @param type - Runtime type (`'claude-code'` | `'codex'`).
 * @param opts - Resolution options (`accountRoot`, `claude-code` only).
 */
export async function resolveLoginCommand(
  type: string,
  opts: ResolveLoginCommandOptions = {}
): Promise<LoginCommand | null> {
  switch (type) {
    case 'codex': {
      const binary = await resolveCodexBinaryPath();
      return binary
        ? { binary, args: ['login'], env: childEnvironment('runtime-login', 'codex') }
        : null;
    }
    case 'claude-code': {
      // `claude auth login` saves the sign-in to the login Keychain on macOS,
      // which a test server never touches (DOR-4423). Only a test server gets
      // here, so the caller's generic "not available" wording is good enough.
      if (process.platform === 'darwin' && !mayReadOsKeychain()) return null;
      const binary = resolveClaudeCliPath();
      if (!binary) return null;
      const root = opts.accountRoot ?? resolveActiveClaudeRoot();
      return {
        binary,
        args: ['auth', 'login'],
        env: childEnvironment('runtime-login', 'claude-code', claudeConfigDirEnv(root)),
      };
    }
    default:
      return null;
  }
}

/**
 * Whether `root` is one of the Claude account roots DorkOS actually knows
 * about ({@link resolveClaudeRootSet}). Guards {@link delegateRuntimeLogin}'s
 * optional `accountRoot` — an id or path from a future caller must never reach
 * a spawn unvalidated.
 *
 * @param root - Candidate account root to check.
 */
function isKnownClaudeAccountRoot(root: string): boolean {
  // The DorkOS credits folder is never signed into: it runs on the credits
  // token alone, and a sign-in stored there would let a credits session bill a
  // person's own subscription the moment the token went missing.
  if (isCreditsClaudeRoot(root)) return false;
  const target = path.resolve(root);
  if (isNeverUseClaudeFolder(root)) return false;
  return signinAccounts().some((known) => path.resolve(known.path) === target);
}

/**
 * Spawn a vendor login and resolve once it settles. Success is a clean exit 0;
 * a non-zero exit, a spawn error, or the {@link LOGIN_TIMEOUT_MS} bound all
 * resolve to an honest `{ ok: false }` (the timeout also kills the child, so no
 * orphaned login lingers). Never rejects — the endpoint always gets a result.
 *
 * @param cmd - Resolved login invocation.
 * @param deps - Injectable timeout + spawn seam (defaults for production).
 */
export function runDelegatedLogin(
  cmd: LoginCommand,
  deps: { timeoutMs?: number; spawn?: SpawnFn } = {}
): Promise<DelegatedLoginResult> {
  const timeoutMs = deps.timeoutMs ?? LOGIN_TIMEOUT_MS;
  const spawn = deps.spawn ?? nodeSpawn;

  return new Promise<DelegatedLoginResult>((resolve) => {
    let settled = false;
    const stderr = new StderrSample();
    const child = spawn(cmd.binary, cmd.args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: cmd.env ?? childEnvironment('runtime-login', 'codex'),
    });

    const finish = (result: DelegatedLoginResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fail = (input: LoginFailureInput): void => {
      if (settled) return;
      const failure = noteLoginFailure('[Connect] delegated login did not complete', input);
      const minutes = Math.max(1, Math.ceil(timeoutMs / 60_000));
      finish({ ok: false, error: loginFailureMessage(failure.reason, minutes) });
    };

    const timer = setTimeout(() => {
      // Never completed — kill the lingering login and degrade honestly.
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      fail({ kind: 'timeout' });
    }, timeoutMs);
    timer.unref?.();

    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.once('error', (err: NodeJS.ErrnoException) => {
      fail({ kind: 'spawn', code: err.code });
    });
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) return finish({ ok: true });
      fail({ kind: 'exit', code, signal, stderr });
    });
  });
}

/**
 * Write a secret to a child's stdin (never its argv) and resolve on a clean
 * exit — the mechanism behind `codex login --with-api-key`. Bounded and
 * throw-free; the secret is never logged and never appears on the command line.
 *
 * @param cmd - The invocation whose stdin receives the secret.
 * @param secret - The plaintext secret to pipe (stdin only).
 * @param deps - Injectable timeout + spawn seam.
 */
export function pipeSecretToChild(
  cmd: LoginCommand,
  secret: string,
  deps: { timeoutMs?: number; spawn?: SpawnFn } = {}
): Promise<DelegatedLoginResult> {
  const timeoutMs = deps.timeoutMs ?? APIKEY_APPLY_TIMEOUT_MS;
  const spawn = deps.spawn ?? nodeSpawn;

  return new Promise<DelegatedLoginResult>((resolve) => {
    let settled = false;
    const stderr = new StderrSample();
    const child = spawn(cmd.binary, cmd.args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      env: cmd.env ?? childEnvironment('runtime-login', 'codex'),
    });

    const finish = (result: DelegatedLoginResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fail = (input: LoginFailureInput): void => {
      if (settled) return;
      const failure = noteLoginFailure('[Connect] API key save did not complete', input);
      finish({ ok: false, error: apiKeyFailureMessage(failure.reason) });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      fail({ kind: 'timeout', step: 'saving_key' });
    }, timeoutMs);
    timer.unref?.();

    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.once('error', (err: NodeJS.ErrnoException) => {
      fail({ kind: 'spawn', code: err.code });
    });
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) return finish({ ok: true });
      fail({ kind: 'exit', code, signal, stderr });
    });

    // Secret transits stdin ONLY — never argv, never a log line.
    try {
      child.stdin?.end(secret);
    } catch (err) {
      fail({ kind: 'spawn', code: (err as NodeJS.ErrnoException | undefined)?.code });
    }
  });
}

/**
 * Delegate a runtime's CLI login end to end: resolve the command, spawn it, and
 * detect completion. Returns an honest, binary-not-found state when the vendor
 * CLI is unresolvable (Codex install is handled in T0; Claude ships bundled).
 *
 * The HTTP route resolves a Claude account by registry ID before entering here.
 * This internal pin is checked against the same server registry before a spawn.
 * A Claude sign-in a person just completed here is confirmed in the same step
 * (DOR-3245): the result carries the masked identity it bound, so no separate
 * review follows. One in an organization the person ruled out is not bound.
 *
 * @param type - Runtime type (`'claude-code'` | `'codex'`).
 * @param deps - Injectable timeout + spawn seam + command resolver (for tests),
 *   plus the optional account pin.
 */
export async function delegateRuntimeLogin(
  type: string,
  deps: {
    timeoutMs?: number;
    spawn?: SpawnFn;
    resolveCommand?: (
      type: string,
      opts?: ResolveLoginCommandOptions
    ) => Promise<LoginCommand | null>;
    accountRoot?: string;
  } = {}
): Promise<DelegatedLoginResult> {
  if (deps.accountRoot !== undefined) {
    if (type !== 'claude-code') {
      return {
        ok: false,
        error: `${runtimeDisplayName(type)} does not support pinning a specific account.`,
      };
    }
    if (!isKnownClaudeAccountRoot(deps.accountRoot)) {
      return { ok: false, error: 'That Claude account is not recognized on your computer.' };
    }
  }

  const target = deps.accountRoot === undefined ? '' : path.resolve(deps.accountRoot);
  const existing = inFlightLogins.get(type);
  if (existing) {
    // Same target: hand back the SAME attempt. Every card watching this runtime
    // then settles on one outcome instead of racing a second browser window.
    if (existing.target === target) return existing.promise;
    // Different account, same runtime: there is one vendor CLI and one browser
    // flow, so this cannot be honoured — and answering with the in-flight
    // attempt's result would report a sign-in for an account nobody signed in.
    return {
      ok: false,
      error: `A sign-in for ${runtimeDisplayName(type)} is already in progress.`,
    };
  }

  const attempt = (async (): Promise<DelegatedLoginResult> => {
    const resolveCommand = deps.resolveCommand ?? resolveLoginCommand;
    const cmd = await resolveCommand(type, { accountRoot: deps.accountRoot });
    if (!cmd) {
      return {
        ok: false,
        error: `The ${runtimeDisplayName(type)} CLI is not available to sign in.`,
      };
    }
    const result = await runDelegatedLogin(cmd, deps);
    // A login that exited 0 is the vendor's own CLI reporting it wrote a working
    // credential for the account we pinned it to — the one moment an operator can
    // end a standing "sign-in stopped working" condition on purpose, instead of
    // waiting for a turn to happen to run on that same account (DOR-1910).
    const confirmed =
      result.ok && type === 'claude-code'
        ? confirmInFlow(signedInAccount(type, deps.accountRoot))
        : undefined;
    if (confirmed && !confirmed.ok) return confirmed;
    if (result.ok) noteLoginLanded(type, deps.accountRoot);
    return confirmed ?? result;
  })();

  inFlightLogins.set(type, { target, promise: attempt });
  try {
    return await attempt;
  } finally {
    // Released on every path — success, honest failure, and the bounded timeout
    // — so a login that never completed cannot wedge the runtime forever.
    inFlightLogins.delete(type);
  }
}

/**
 * End a standing "sign-in stopped working" condition: the vendor's own CLI just
 * wrote a working credential, from a browser login or a pasted key.
 *
 * @param type - Runtime type the credential is for.
 * @param accountRoot - The caller's explicit pin, when it had one.
 */
export function noteLoginLanded(type: string, accountRoot?: string): void {
  noteSigninRepaired(type, signedInAccount(type, accountRoot), 'login');
}

/**
 * End Claude's warnings once a key Anthropic accepted is saved: every account's
 * next chat uses it. The accounts stay marked signed out, because their plans
 * still are.
 *
 * Two warnings stay. Chats on DorkOS credits never get the key, and a failure
 * that names no account may have been one of those.
 */
export function noteClaudeKeySaved(): void {
  endSigninWarnings(
    'claude-code',
    'key',
    (accountRoot) => accountRoot === undefined || isCreditsClaudeRoot(accountRoot)
  );
}

/**
 * End the warnings a key saved for OpenCode answers, once its service accepted
 * it: OpenCode's own, and Claude's too when it is an Anthropic key, because both
 * read the same one.
 *
 * An Anthropic key checked at a custom address ends neither: no runtime is
 * given that address, so nothing shows Anthropic itself accepts the key.
 *
 * @param providerId - The service the key is for.
 * @param checkedAt - The address it was checked at, if not the service's own.
 * @param onCredits - Whether OpenCode runs on DorkOS credits, which never use the key.
 */
export function noteOpenCodeKeySaved(
  providerId: string,
  checkedAt: string | null | undefined,
  onCredits: () => boolean = openCodeRunsOnCredits
): void {
  const isAnthropic = providerId === 'anthropic';
  if (isAnthropic && !isAnthropicAddress(checkedAt)) return;
  if (!onCredits()) noteSigninRepaired('opencode', undefined, 'key');
  if (isAnthropic) noteClaudeKeySaved();
}

/**
 * Which account a completed login just wrote a credential for, spelled the way
 * `ClaudeCodeRuntime.getSessionAccount` spells it (`path.resolve`d), so the
 * sign-in watch can match the two with `===`.
 *
 * Resolved here rather than read back off `cmd.env`: `claudeConfigDirEnv`
 * deliberately leaves `CLAUDE_CONFIG_DIR` unset when the target IS the default
 * root, so the env would answer "no account" for the very account most people
 * sign in to — and an unnamed account clears every account of the runtime.
 *
 * `undefined` for every other runtime: `codex` has one home directory and no
 * account concept here, so its login is evidence about the only credential it
 * has. `undefined` is also the answer when the active root cannot be resolved at
 * all — an unnamed account clears the runtime's whole condition, which is the
 * right degradation for a machine that turned out to have nothing to
 * distinguish.
 *
 * @param type - Runtime type the login ran for.
 * @param accountRoot - The caller's explicit pin, when it had one.
 */
function signedInAccount(type: string, accountRoot: string | undefined): string | undefined {
  if (type !== 'claude-code') return undefined;
  const root = accountRoot ?? resolveActiveClaudeRoot();
  return root ? path.resolve(root) : undefined;
}

/**
 * Bind the sign-in a person just completed to its folder, and say which it is.
 * `undefined` when its identity cannot be read (an API-key folder): the login
 * still worked, and nothing is bound. One in an organization the person ruled
 * out is never bound.
 *
 * @param root - The folder the login wrote a credential for.
 */
function confirmInFlow(root: string | undefined): DelegatedLoginResult | undefined {
  const policy = accountSigninPolicy();
  if (!root || !policy) return undefined;
  const identity = readAccountLoginMetadata(root);
  if (!identity) return undefined;
  if (policy.deniesOrganization(identity.organizationUuid)) {
    return {
      ok: false,
      identity: { state: 'blocked' },
      error: 'This sign-in is in an organization you ruled out.',
    };
  }
  policy.accept(root, identity);
  return { ok: true, identity: policy.assess(root, identity) };
}

/**
 * The line a person sees when saving an API key did not work. A refused key
 * is the usual cause, so "check it" is the default next step; a timeout or an
 * unreachable service says so instead, because re-checking a good key fixes
 * neither.
 *
 * @param reason - What went wrong.
 */
function apiKeyFailureMessage(reason: LoginFailureReason): string {
  switch (reason) {
    case 'timeout':
      return 'Saving the API key timed out. Try again.';
    case 'network':
      return loginFailureMessage('network');
    case 'spawn_failed':
      return 'Couldn’t save the API key. Reinstall DorkOS, then try again.';
    default:
      return 'Couldn’t save the API key. Check it, then try again.';
  }
}

/**
 * Log why a login or key save did not complete, and return the redacted record.
 * CLI stderr may contain an address, token or browser URL, so only
 * {@link classifyLoginFailure}'s fixed fields reach the log (DOR-4426).
 *
 * @param message - The log line.
 * @param input - What the child process did.
 */
function noteLoginFailure(message: string, input: LoginFailureInput): LoginFailure {
  const failure = classifyLoginFailure(input);
  logger.warn(message, { ...failure });
  return failure;
}
