/**
 * One model call, owned by the server, that can read nothing but its prompt.
 *
 * Some server features want a single text answer from the model about data
 * they hand it, with no agent turn around it (the memory tidy, DOR-4308, sends
 * an agent's own notes and wants one JSON answer back). That call must be
 * clean by construction: the notes are data, and nothing in them may reach a
 * tool, a file, a setting or a server. So the Claude Code binary runs with no
 * built-in tools, no MCP servers, no setting files (so no CLAUDE.md, hooks,
 * plugins or skills), a plain system prompt, one turn, no transcript, and a
 * fresh empty folder as its working directory, removed afterwards.
 *
 * It bills the agent's own account, picked the way a turn picks it
 * (`resolveLaunchAccountRoot`). An agent whose launch would run on DorkOS
 * credits is refused: the tidy does not spend credits.
 *
 * @module services/runtimes/claude-code/one-shot/one-shot-completion
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { query, type Options, type Query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { defuseUntrustedPrompt } from '@dorkos/shared/untrusted-text';

import { childEnvironment } from '../../shared/runtime-environment-config.js';
import { claudeConfigDirEnv, resolveLaunchAccountRoot } from '../claude-config-dir.js';
import { isCreditsClaudeRoot } from '../credits-root.js';
import { resolveClaudeBinaryBeforePath } from '../sdk/sdk-utils.js';

/** The project the account ladder judges by, as `resolveLaunchAccountRoot` takes it. */
type LaunchProject = Parameters<typeof resolveLaunchAccountRoot>[0]['project'];

/** How long a one-shot call may take when the caller does not say. */
const ONE_SHOT_TIMEOUT_MS = 120_000;

/** One question for the model, answered in one turn with no tools. */
export interface OneShotRequest {
  /** The whole system prompt, sent as-is (never the Claude Code preset). */
  system: string;
  /**
   * The single user message. Data in it is only ever read as text, so it is sent through
   * `defuseUntrustedPrompt`: a caller that keeps words from the answer undoes that with
   * `restoreFileReferences`.
   */
  prompt: string;
  /** The agent manifest's `account` id (e.g. `claude3`); unset means the machine default. */
  account?: string;
  /** The agent's id, which decides whether its manifest may name credits. */
  agentId?: string;
  /** The agent's folder, used only to find its project for account rules; never the working directory. */
  agentPath?: string;
  /** The model to ask; unset means the SDK's default. */
  model?: string;
  /** How long the call may take, in ms (default {@link ONE_SHOT_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** Stops the call early. */
  signal?: AbortSignal;
}

/** The model's answer and what it cost. */
export interface OneShotResult {
  /** The final answer text. */
  text: string;
  /** The model that answered, when the SDK said. */
  model?: string;
  /** Every input token, cached or not, when the SDK said. */
  inputTokens?: number;
  /** Output tokens, when the SDK said. */
  outputTokens?: number;
}

/** Why a one-shot call failed. */
type OneShotErrorCode =
  'credits-skipped' | 'account-refused' | 'timeout' | 'aborted' | 'no-answer' | 'failed';

/** A one-shot call that failed. The message is plain; the SDK's own error is on `cause`. */
class OneShotError extends Error {
  /**
   * Build the error.
   *
   * @param code - Why the call failed.
   * @param message - A plain sentence safe to show or log.
   * @param cause - The underlying error, if any.
   */
  constructor(
    readonly code: OneShotErrorCode,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'OneShotError';
  }
}

/** The slice of the SDK `Query` a one-shot call uses. */
type OneShotQuery = AsyncIterable<SDKMessage> & Pick<Query, 'close'>;

/** Injectable collaborators, all defaulted for production. */
export interface ClaudeOneShotDeps {
  /** Builds the SDK query (default: the SDK's `query`). */
  queryFactory?: (params: { prompt: string; options: Options }) => OneShotQuery;
  /** The Claude account folder the call runs in (default: the launch ladder, see {@link resolveOneShotAccountRoot}). */
  resolveAccountRoot?: (req: OneShotRequest) => Promise<string>;
  /**
   * The project an agent's folder belongs to, for the account rules. Handed in
   * by the composition root, because the lookup is front-door code this
   * computer-side module may not import.
   */
  projectOf?: (folder: string) => Promise<LaunchProject>;
  /** The Claude Code binary to spawn (default: the runtime's filesystem rungs). */
  binaryPath?: string | undefined;
  /** A stored Claude key as env, handed in by the composition root (default: none; the account's sign-in is used). */
  credentialEnv?: () => Promise<Record<string, string>>;
  /** Where the empty working folder is made (default: `os.tmpdir()`). */
  tmpRoot?: string;
}

/**
 * The account folder an agent's one-shot call runs in: the same ladder a new
 * turn walks (the manifest's account, then the machine default), judged by the
 * agent's project.
 *
 * @param req - The request, for its account, agent id and agent folder.
 * @returns The Claude config folder to run in.
 * @throws {OneShotError} `account-refused` when no account may run it.
 */
async function resolveOneShotAccountRoot(
  req: OneShotRequest,
  projectOf?: (folder: string) => Promise<LaunchProject>
): Promise<string> {
  const launch = resolveLaunchAccountRoot({
    agentAccountId: req.account,
    agentId: req.agentId,
    project: req.agentPath && projectOf ? await projectOf(req.agentPath) : null,
  });
  if (!launch.ok)
    throw new OneShotError('account-refused', 'No account may run this here.', launch.error);
  return launch.root;
}

/**
 * Wait for the final `result` message and read the answer from it.
 *
 * @param q - The running query.
 */
async function collectResult(q: OneShotQuery): Promise<OneShotResult> {
  let model: string | undefined;
  for await (const message of q) {
    if (message.type === 'system' && message.subtype === 'init') model = message.model;
    if (message.type !== 'result') continue;
    if (message.subtype !== 'success' || message.is_error)
      throw new OneShotError('failed', 'The model call failed.', message);
    const usage = message.usage;
    return {
      text: message.result,
      ...(model ? { model } : {}),
      inputTokens:
        usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens,
      outputTokens: usage.output_tokens,
    };
  }
  throw new OneShotError('no-answer', 'The model ended without an answer.');
}

/**
 * Build the server's one-shot model call through the Claude Agent SDK.
 *
 * @param deps - Injectable collaborators.
 * @returns A function that asks one question and resolves with the answer.
 */
export function createClaudeOneShot(
  deps: ClaudeOneShotDeps = {}
): (req: OneShotRequest) => Promise<OneShotResult> {
  const queryFactory: NonNullable<ClaudeOneShotDeps['queryFactory']> = deps.queryFactory ?? query;
  const resolveRoot =
    deps.resolveAccountRoot ??
    ((req: OneShotRequest) => resolveOneShotAccountRoot(req, deps.projectOf));
  const credentialEnv = deps.credentialEnv ?? (async (): Promise<Record<string, string>> => ({}));

  return async function oneShot(req: OneShotRequest): Promise<OneShotResult> {
    if (req.signal?.aborted) throw new OneShotError('aborted', 'The model call was stopped.');
    const root = await resolveRoot(req);
    // Credits are never spent by a one-shot call (v1): the tidy skips the agent.
    if (isCreditsClaudeRoot(root))
      throw new OneShotError(
        'credits-skipped',
        'This agent runs on DorkOS credits, so it is skipped.'
      );
    let accountEnv: ReturnType<typeof claudeConfigDirEnv>;
    try {
      accountEnv = claudeConfigDirEnv(root);
    } catch (err) {
      throw new OneShotError('account-refused', 'This account is turned off here.', err);
    }
    const binary = 'binaryPath' in deps ? deps.binaryPath : resolveClaudeBinaryBeforePath();
    const keyEnv = await credentialEnv();

    const controller = new AbortController();
    let reason: 'timeout' | 'aborted' | undefined;
    const stop = (why: 'timeout' | 'aborted') => {
      reason ??= why;
      controller.abort();
    };
    const onCallerAbort = () => stop('aborted');
    req.signal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = setTimeout(() => stop('timeout'), req.timeoutMs ?? ONE_SHOT_TIMEOUT_MS);
    let cwd: string | undefined;
    let q: OneShotQuery | undefined;
    try {
      // A fresh empty folder: nothing in it to read, never an agent's folder.
      cwd = await mkdtemp(path.join(deps.tmpRoot ?? os.tmpdir(), 'dorkos-one-shot-'));
      const env = {
        ...childEnvironment('claude-code', 'warmup', { ...accountEnv, ...keyEnv }),
        // Set beside the projection, not through it: the `warmup` purpose does
        // not list this override. Moves into the overrides once a `one-shot`
        // purpose admits it (runtime-environment.ts).
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      };
      q = queryFactory({
        prompt: defuseUntrustedPrompt(req.prompt),
        options: {
          cwd,
          systemPrompt: req.system,
          // `[]` turns off every built-in tool: no file, shell or web access.
          tools: [],
          mcpServers: {},
          strictMcpConfig: true,
          // No CLAUDE.md, settings, hooks, plugins or skills from any folder.
          settingSources: [],
          plugins: [],
          skills: [],
          permissionPrompts: 'none',
          maxTurns: 1,
          persistSession: false,
          abortController: controller,
          env,
          ...(req.model ? { model: req.model } : {}),
          ...(binary ? { pathToClaudeCodeExecutable: binary } : {}),
        },
      });
      const stopped = new Promise<never>((_, reject) => {
        const fail = () => reject(new Error('stopped'));
        if (controller.signal.aborted) fail();
        else controller.signal.addEventListener('abort', fail, { once: true });
      });
      const answer = collectResult(q);
      // A stop settles the race first; the iterator's own late failure is not news.
      answer.catch(() => undefined);
      return await Promise.race([answer, stopped]);
    } catch (err) {
      if (reason === 'timeout')
        throw new OneShotError('timeout', 'The model took too long to answer.', err);
      if (reason === 'aborted')
        throw new OneShotError('aborted', 'The model call was stopped.', err);
      if (err instanceof OneShotError) throw err;
      throw new OneShotError('failed', 'The model call failed.', err);
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onCallerAbort);
      // Only closing the query ends the CLI child (see `warmCommands` in
      // claude-code-runtime.ts).
      q?.close();
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  };
}
