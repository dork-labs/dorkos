/**
 * Runtime connect + provisioning routes, mounted at `/api/runtimes`.
 *
 * The forward-looking home for per-runtime connect actions (ADR-0318): opt-in
 * OpenCode provisioning (ADR-0317), the native paste-key endpoints (T1 task 2.3),
 * the OpenRouter Gateway paste-key/OAuth-PKCE/catalog endpoints (task 2.6), and
 * the Ollama pull and install (task 2.7). Every action
 * here is host-mutating or secret-bearing, so all endpoints are loopback-only and
 * no endpoint ever echoes or logs a secret.
 *
 * @module routes/runtimes
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { RuntimeProvisionProgress, RuntimeProvisionResult } from '@dorkos/shared/transport';
import { provisionOpenCode } from '../services/runtimes/opencode/providers/provision.js';
import { provisionCodex } from '../services/runtimes/codex/provision.js';
import { provisionClaudeCode } from '../services/runtimes/claude-code/tooling/provision.js';
import {
  storeRuntimeCredential,
  storeProviderCredential,
  checkProviderCredential,
  checkRuntimeCredential,
} from '../services/runtimes/connect/credentials.js';
import { ConnectError } from '../services/runtimes/connect/connect-error.js';
import {
  buildAuthorizeUrl,
  handleOpenRouterCallback,
  openRouterOAuthStore,
  storeOpenRouterKeyReference,
  OpenRouterError,
} from '../services/runtimes/opencode/providers/openrouter.js';
import { OllamaPullRequestSchema } from '../services/core/openapi/served-streams-openapi.js';
import { pullOllamaModel } from '../services/runtimes/opencode/providers/ollama.js';
import { provisionOllama } from '../services/runtimes/opencode/providers/ollama-provision.js';
import { DEFAULT_OLLAMA_MODEL_ID } from '../services/runtimes/opencode/providers/ollama-catalog.js';
import { logger } from '../lib/logger.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { respondWithSignInLanding } from '../http/sign-in-landing-response.js';
import type { SignInFailureReason } from '@dorkos/shared/sign-in-landing';
import { readQuery } from '../http/request-query.js';
import { wireAccountEligibilityWrites } from './runtimes-account-eligibility.js';
import { accountRuleWrites } from './runtimes-account-rule-writes.js';
import { setAccountRuleWrites } from '../services/core/runtime-doors/account-rules/account-rule-port.js';
import {
  connectErrorProblem,
  refuseNonLocalProvisioning,
  holdCredentialSave,
  refuseCredentialChange,
  refuseNonLoopback,
  requestProtocol,
  streamSseAction,
} from './runtimes-http.js';
import { createDoeSetupRoutes } from './runtimes-doe-setup.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { withoutReferringPage } from '../services/core/auth/oauth-callback-arrival.js';

const SecretBodySchema = z.object({ secret: z.string().min(1) });
const OpenRouterKeyBodySchema = z.object({ key: z.string().min(1) });
const ProviderCredentialBodySchema = z.object({
  providerId: z.string().min(1),
  // An EMPTY string is a real request, not a malformed one: it means "keep the
  // key you already have, I only changed the address". The service decides
  // whether there is a saved key to keep, and 400s when there is not.
  secret: z.string(),
  baseURL: z.string().nullable().optional(),
});
/** A key to TRY: omitted means "try the key that is already saved". */
const CheckProviderBodySchema = z.object({
  providerId: z.string().min(1),
  secret: z.string().min(1).optional(),
  baseURL: z.string().nullable().optional(),
});
/** A runtime key to TRY: omitted means "try the key that is already saved". */
const CheckSecretBodySchema = z.object({ secret: z.string().min(1).optional() });

/** A runtime's on-demand provisioning function (streams progress, resolves to a result). */
type ProvisionFn = (
  onProgress: (progress: RuntimeProvisionProgress) => void
) => Promise<RuntimeProvisionResult>;

/**
 * Stream an on-demand runtime install over SSE. Every provisioning runtime
 * shares this handler — the SSE frame contract is identical across runtimes so
 * the client renders one flow. Loopback-only (host-mutating).
 *
 * @param c - The request's context (loopback-checked before any output).
 * @param provision - The runtime's provisioning function.
 * @param runtimeLabel - Display name for the defensive fallback error message.
 * @returns The refusal, or the stream's marker once it has ended.
 */
async function streamRuntimeProvision(
  c: Context<ApiEnv>,
  provision: ProvisionFn,
  runtimeLabel: string
): Promise<Response> {
  const refused = refuseNonLocalProvisioning(c);
  if (refused) return refused;

  return streamSseAction(
    c,
    provision,
    { ok: false, error: `Could not install ${runtimeLabel}. Please try again.` },
    `[Runtimes] ${runtimeLabel} provisioning failed unexpectedly`
  );
}

/** What the runtime routes read from the running server. */
export interface RuntimesRouterDeps {
  /** Where account-rule changes are recorded; absent in a test that does not watch it. */
  activity?: ActivityService;
}

/**
 * Create the runtime connect and provisioning routes.
 *
 * @param deps - See {@link RuntimesRouterDeps}.
 * @returns The routes, to mount at `/api/runtimes`.
 */
export function createRuntimesRoutes(deps: RuntimesRouterDeps = {}): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  // The Claude sign-in list (`/claude-code/signins`) is capabilities the mount serves
  // (`services/core/runtime-doors/signin-capabilities.ts`, DOR-4978).

  // Which Claude accounts may work in which projects (spec `flow-multiproject`
  // §8.6), in their own module; mounted first so no `/:type/...` pattern below
  // can shadow them.
  wireAccountEligibilityWrites(deps.activity);
  // The account-rule writes are capabilities the mount serves (`runtimes.set_project_accounts`
  // and its three siblings, DOR-4978), writing through `runtimes-account-rule-writes.ts`.
  setAccountRuleWrites(accountRuleWrites(deps.activity));

  /**
   * POST /api/runtimes/opencode/provision — opt-in, on-demand OpenCode install.
   *
   * Streams install progress as `progress` SSE frames and a terminal `result`
   * frame carrying the {@link provisionOpenCode} outcome. Loopback-only.
   */
  router.post('/opencode/provision', (c) =>
    streamRuntimeProvision(c, provisionOpenCode, 'OpenCode')
  );

  /**
   * POST /api/runtimes/codex/provision — opt-in, on-demand Codex install (ADR-0317).
   *
   * The one-click fallback when the SDK-vendored Codex binary is absent. Shares the
   * exact SSE frame contract as the OpenCode endpoint: `progress` frames then a
   * terminal `result` frame carrying the {@link provisionCodex} outcome. Loopback-only.
   */
  router.post('/codex/provision', (c) => streamRuntimeProvision(c, provisionCodex, 'Codex'));

  /**
   * POST /api/runtimes/claude-code/provision — opt-in, on-demand Claude Code install.
   *
   * The endpoint behind the "Install Claude" action the readiness projection
   * already offered when no `claude` binary resolves; without it that button
   * answered 404 and looked to the person like nothing happening (DOR-1334 / F4).
   * Installs the SDK's per-platform binary package, version-locked to the SDK pin.
   * Same SSE frame contract as the codex/opencode endpoints. Loopback-only.
   */
  router.post('/claude-code/provision', (c) =>
    streamRuntimeProvision(c, provisionClaudeCode, 'Claude Code')
  );

  // --- OpenRouter (OpenCode Gateway) -----------------------------------------
  // Registered before the generic `/:type/*` routes for readability; the path
  // shapes never overlap (these are 3+ segments, the generic ones are 2).

  /**
   * POST /api/runtimes/opencode/openrouter/key — validate + store an OpenRouter
   * key (paste-key path). Returns only `{ ok }` (+ honest error) — never the key.
   */
  router.post('/opencode/openrouter/key', async (c) => {
    const refused = refuseCredentialChange(c);
    if (refused) return refused;
    const parsed = OpenRouterKeyBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, { detail: 'An OpenRouter key is required.' });
    }
    const { key } = parsed.data;
    // The same kind of key as a provider's: it chooses whose account every prompt
    // is sent on (Security S6 on DOR-4355 M3).
    return holdCredentialSave(c, {
      target: 'opencode-provider:openrouter',
      input: { op: 'openrouter-key' },
      reason: "Send OpenCode's prompts to OpenRouter, with the key you typed.",
      run: async () => {
        try {
          await storeOpenRouterKeyReference(key);
          return c.json({ ok: true });
        } catch (err) {
          // Invalid key / unreachable OpenRouter are expected outcomes — return an
          // honest result, not an exception. Never surface the key.
          if (err instanceof OpenRouterError) {
            // eslint-disable-next-line problem-only/no-error-body -- a 200 with `ok: false` is a result, not an error answer.
            return c.json({ ok: false, error: err.message });
          }
          logger.error('[Runtimes] OpenRouter key store failed unexpectedly');
          return problem(c, 'internal_error', { detail: 'Could not save the OpenRouter key.' });
        }
      },
    });
  });

  /**
   * POST /api/runtimes/opencode/openrouter/oauth-flows — begin OAuth-PKCE. Mints
   * a verifier + state (verifier stays server-side) and returns the authorize URL
   * (with a loopback callback embedding the state) plus the state to poll.
   */
  router.post('/opencode/openrouter/oauth-flows', (c) => {
    const refused = refuseCredentialChange(c);
    if (refused) return refused;
    const callbackBase = openRouterCallbackBase(c);
    // The sign-in ends in a key that decides where prompts go, so the link is only
    // minted once the owner confirms it's them (Security S6 on DOR-4355 M3).
    return holdCredentialSave(c, {
      target: 'opencode-provider:openrouter',
      input: { op: 'openrouter-oauth-start' },
      reason: 'Sign OpenCode in to OpenRouter, so its prompts go to your OpenRouter account.',
      run: async () => c.json(startOpenRouterOAuth(callbackBase)),
    });
  });

  /**
   * GET /api/runtimes/opencode/openrouter/oauth/callback — the loopback landing the
   * browser is redirected to after authorization. Validates state, exchanges the
   * code for a scoped key, stores it by reference, and sends the browser on to
   * the app's sign-in landing page (`http/sign-in-landing-response.ts`).
   * Loopback-only (the user's own browser hits it).
   */
  router.get('/opencode/openrouter/oauth/callback', async (c) => {
    // The provider's page is the Referer here; judge where the request came from.
    if (!isAtThisComputer(withoutReferringPage(honoRequestFacts(c)))) {
      return c.body('Not available.', 403, { 'Content-Type': HTML_TYPE });
    }
    const query = readQuery(c);
    const state = typeof query.state === 'string' ? query.state : undefined;
    const code = typeof query.code === 'string' ? query.code : undefined;
    const error = typeof query.error === 'string' ? query.error : undefined;
    const result = await handleOpenRouterCallback({ state, code, error });
    const connected = result.status === 'connected';
    // The page's Try again restarts this flow under the same state when the
    // store still holds it, so the app polling that state sees the new attempt;
    // it calls back to the same address this callback arrived on.
    const callbackBase = openRouterCallbackBase(c);
    return respondWithSignInLanding(c, {
      service: 'openrouter',
      serviceName: 'OpenRouter',
      connected,
      ...(connected ? {} : { reason: openRouterFailureReason({ state, code, error }, result) }),
      ...(connected
        ? {}
        : {
            retry: async () => ({
              kind: 'authorize' as const,
              authorizeUrl: startOpenRouterOAuth(callbackBase, state).authorizeUrl,
            }),
          }),
    });
  });

  // GET /api/runtimes/opencode/openrouter/oauth/status is a capability the mount
  // serves (`services/core/runtime-doors/computer-read-capabilities.ts`, DOR-4978).

  // --- Ollama (OpenCode Local) -----------------------------------------------

  // Finding Ollama and the suggested model list are capabilities the mount serves
  // (`services/core/runtime-doors/runtime-setup/runtime-setup-reads.ts`, DOR-4978).

  /**
   * POST /api/runtimes/opencode/ollama/pull — trigger a single Ollama pull and
   * STREAM download progress (mirrors the provision endpoint's SSE shape: `progress`
   * frames then a terminal `result`). Loopback-only.
   *
   * Any syntactically valid Ollama tag is accepted, curated or not (spec §3) — a
   * non-curated pull skips the curated pre-gate; a malformed tag is rejected up
   * front (before the stream opens). Post-pull fit verdicts are delivered by the
   * detection endpoint's installed list, not this stream. DorkOS never owns or
   * manages Ollama's library.
   */
  router.post('/opencode/ollama/pull', async (c) => {
    const refused = refuseNonLoopback(c);
    if (refused) return refused;

    const parsed = OllamaPullRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'That is not a valid Ollama model name.',
      });
    }
    const model = parsed.data.model ?? DEFAULT_OLLAMA_MODEL_ID;

    return streamSseAction(
      c,
      (onProgress) => pullOllamaModel(model, onProgress),
      { ok: false, model, error: 'Could not pull the model. Please try again.' },
      '[Runtimes] Ollama pull failed unexpectedly'
    );
  });

  /**
   * POST /api/runtimes/opencode/ollama/provision — guided, password-free Ollama
   * install (spec §13). STREAMS install progress (mirrors the provision endpoint's
   * SSE shape: `progress` frames then a terminal `result`); the terminal result
   * carries the resolved install method and a fresh detection re-probe. macOS via
   * Homebrew, Windows via winget; `manual` platforms resolve to an honest
   * `ok: false` (the client shows the copyable command). Loopback-only, no sudo.
   */
  router.post('/opencode/ollama/provision', async (c) => {
    const refused = refuseNonLocalProvisioning(c);
    if (refused) return refused;

    return streamSseAction(
      c,
      provisionOllama,
      { ok: false, installMethod: 'manual', error: 'Could not install Ollama. Please try again.' },
      '[Runtimes] Ollama install failed unexpectedly'
    );
  });

  /**
   * POST /api/runtimes/opencode/provider/credential/checks — try a key against the
   * service it belongs to and save NOTHING. Backs the Test button, and runs the
   * same check a save runs. An omitted `secret` tries the key already saved for
   * that service. Loopback-only; the response never echoes the key.
   *
   * A key that is not accepted is a 200 carrying `{ ok: false, … }`, not an error
   * status: the request succeeded and the answer is "no", which is exactly what
   * the person asked for.
   */
  router.post('/opencode/provider/credential/checks', async (c) => {
    const refused = refuseNonLoopback(c);
    if (refused) return refused;
    const parsed = CheckProviderBodySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, { detail: 'Name the service the key is for.' });
    }
    try {
      const result = await checkProviderCredential({
        providerId: parsed.data.providerId,
        secret: parsed.data.secret ?? null,
        baseURL: parsed.data.baseURL ?? null,
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof ConnectError) return connectErrorProblem(c, err);
      logger.error('[Runtimes] Provider key check failed unexpectedly');
      return problem(c, 'internal_error', { detail: 'Could not check the key.' });
    }
  });

  /**
   * POST /api/runtimes/opencode/provider/credential — the OpenCode Direct-provider
   * path: store an OpenAI-compatible provider's key by reference, select it as
   * OpenCode's provider, and record an optional base URL. Persists only the
   * reference; the response never echoes the secret. Loopback-only. (Distinct from
   * the generic `/:type/credential` route, which is keyed by runtime type — this is
   * keyed by an arbitrary provider id.)
   */
  router.post('/opencode/provider/credential', async (c) => {
    const refused = refuseCredentialChange(c);
    if (refused) return refused;
    const parsed = ProviderCredentialBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'Send the service name and its API key.',
      });
    }
    const { providerId, secret } = parsed.data;
    const baseURL = parsed.data.baseURL ?? null;
    // The key and the address choose where every prompt goes (Security S6 on DOR-4355 M3).
    return holdCredentialSave(c, {
      target: `opencode-provider:${providerId}`,
      input: { op: 'provider-credential', providerId, baseURL },
      reason: baseURL
        ? `Send OpenCode's prompts to ${providerId} at ${baseURL}, with the key you typed.`
        : `Send OpenCode's prompts to ${providerId}, with the key you typed.`,
      run: async () => {
        try {
          const { ref } = await storeProviderCredential({ providerId, secret, baseURL });
          return c.json({ ref });
        } catch (err) {
          if (err instanceof ConnectError) return connectErrorProblem(c, err);
          // Never include the secret or a raw stack in the response or log.
          logger.error('[Runtimes] Provider credential store failed unexpectedly');
          return problem(c, 'internal_error', { detail: 'Could not save the key. Try again.' });
        }
      },
    });
  });

  // The DorkOS model setup, in its own module. Mounted before the generic
  // `/:type/...` routes below, as it was, so `POST /doe/credential` is never
  // taken for a runtime named `doe`.
  router.route('/doe', createDoeSetupRoutes());

  // --- Generic per-runtime connect (Claude, Codex) ---------------------------
  // The reads (account usage, found folders, a key's status), an account's usage check, hiding a
  // found folder and a vendor's own sign-in are capabilities the mount serves
  // (`services/core/runtime-doors`, DOR-4978).

  /**
   * POST /api/runtimes/:type/credential/checks — try this runtime's key against the
   * service that issues it and save NOTHING. An omitted `secret` tries the saved
   * key, which only Claude Code holds. Loopback-only; never echoes the key.
   */
  router.post('/:type/credential/checks', async (c) => {
    const refused = refuseNonLoopback(c);
    if (refused) return refused;
    const type = c.req.param('type');
    const parsed = CheckSecretBodySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, { detail: 'An API key must be a string.' });
    }
    try {
      const result = await checkRuntimeCredential(type, parsed.data.secret ?? null);
      return c.json(result);
    } catch (err) {
      if (err instanceof ConnectError) return connectErrorProblem(c, err);
      logger.error('[Runtimes] Credential check failed unexpectedly', { type });
      return problem(c, 'internal_error', { detail: 'Could not check the API key.' });
    }
  });

  /**
   * POST /api/runtimes/:type/credential — store a runtime's native API key
   * (paste-key path). Persists only the reference; the response never echoes the
   * secret. Loopback-only.
   */
  router.post('/:type/credential', async (c) => {
    const refused = refuseCredentialChange(c);
    if (refused) return refused;
    const type = c.req.param('type');
    const parsed = SecretBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, { detail: 'An API key is required.' });
    }
    const { secret } = parsed.data;
    // The key chooses whose account every prompt is sent on (Security S6 on DOR-4355 M3).
    return holdCredentialSave(c, {
      target: `runtime:${type}`,
      input: { op: 'runtime-credential', type },
      reason: `Run ${type} on the key you typed.`,
      run: async () => {
        try {
          const { ref } = await storeRuntimeCredential(type, secret);
          return c.json({ ref });
        } catch (err) {
          if (err instanceof ConnectError) return connectErrorProblem(c, err);
          // Never include the secret or a raw stack in the response or log.
          logger.error('[Runtimes] Credential store failed unexpectedly', { type });
          return problem(c, 'internal_error', { detail: 'Could not save the API key.' });
        }
      },
    });
  });

  return router;
}

/** The OAuth landing's type, as Express's `send` set it for a string body. */
const HTML_TYPE = 'text/html; charset=utf-8';

/**
 * The address OpenRouter calls back on: this request's own scheme and host, so
 * the browser comes back to the address it signed in from.
 */
function openRouterCallbackBase(c: Context<ApiEnv>): string {
  return `${requestProtocol(c)}://${honoRequestFacts(c).headers.host}`;
}

/**
 * Begin an OpenRouter OAuth-PKCE flow: mint a verifier and state (the verifier
 * stays server-side) and build the authorize URL with a loopback callback
 * embedding the state.
 *
 * @param callbackBase - The scheme and host OpenRouter should call back on.
 * @param again - A flow to restart under its own state; a new one starts when
 *   the store no longer holds it or it already connected.
 */
function startOpenRouterOAuth(
  callbackBase: string,
  again?: string
): { authorizeUrl: string; state: string } {
  const { state, challenge } =
    (again ? openRouterOAuthStore.restart(again) : null) ?? openRouterOAuthStore.start();
  const callbackUrl = `${callbackBase}/api/runtimes/opencode/openrouter/oauth/callback?state=${state}`;
  return { authorizeUrl: buildAuthorizeUrl(callbackUrl, challenge), state };
}

/**
 * Why an OpenRouter callback failed, as the landing page's reason code. No
 * state, or one this server no longer holds (`handleOpenRouterCallback` says
 * the link expired), is an expired link; no code, or an error from OpenRouter,
 * is the person backing out; anything else is a failed exchange.
 */
function openRouterFailureReason(
  args: { state?: string; code?: string; error?: string },
  result: { error?: string }
): SignInFailureReason {
  if (!args.state || result.error?.includes('expired')) return 'expired';
  if (args.error || !args.code) return 'cancelled';
  return 'failed';
}
