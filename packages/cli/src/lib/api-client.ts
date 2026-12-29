/**
 * Thin HTTP client for talking to a running DorkOS server from the CLI.
 *
 * The CLI assumes the server is reachable on `localhost:<port>`. Port
 * resolution mirrors the cleanup command's pattern: explicit env var first,
 * then `~/.dork/config.json`, then the default. No retries — a single failed
 * call surfaces the underlying error so the caller can render it directly.
 *
 * ## Credentials
 *
 * When login is on, the app-wide `/api/*` gate accepts a Better Auth session
 * cookie (browsers) or a personal API key as `Authorization: Bearer <key>`.
 * Individual routes can require that API-key program identity even when the
 * app-wide gate is transparent. The CLI has no cookie, so it presents a key
 * resolved by {@link resolveApiKey}: `DORKOS_API_KEY` first, then a key saved in
 * `<dork home>/api-key`. Note the branch is on key PRESENCE, not on server state
 * (which the CLI cannot know before it calls): with no key set up nothing is sent,
 * and a key that IS set up rides along on every call. Each route then decides
 * whether that credential is required, accepted, or deliberately refused.
 *
 * The agent identity token (`X-DorkOS-Agent`) is independent from the API key:
 * it identifies an inherited agent context and never stands in for a key. Some
 * strict owner/program boundaries deliberately refuse calls that carry it.
 *
 * @module lib/api-client
 */
import fs from 'node:fs';
import path from 'node:path';
import { readErrorBody, type ProblemIssues } from '@dorkos/shared/problem';
import { resolveDorkHome } from './dork-home.js';

/** Default server port — kept in sync with `@dorkos/shared/constants`. */
const DEFAULT_PORT = 4242;

/** Env var holding the personal API key the CLI presents on gated `/api/*` calls. */
const API_KEY_ENV_VAR = 'DORKOS_API_KEY';

/**
 * File under the dork home holding that same key, so it survives a new shell and
 * so agent subprocesses (which inherit the server's env, not the person's) can
 * reach API-key program routes and a login-on instance. A sibling of
 * `mcp-local-token`; the operator saves their key here once, owner-only.
 */
const API_KEY_FILE_NAME = 'api-key';

/**
 * The HTTP error body the API answers with: a problem document (the
 * marketplace maps service errors through `marketplaceProblemOf` in
 * `apps/server/src/services/marketplace/lib/error-problem.ts`), so the CLI can detect
 * conflict reports and validation errors without parsing free-form messages.
 */
export interface ApiErrorBody {
  /** The older body's message; a problem document says `detail` instead. */
  error?: string;
  /** A problem document's explanation of this occurrence. */
  detail?: string;
  /** A problem document's short summary. */
  title?: string;
  conflicts?: unknown[];
  errors?: unknown[];
  details?: unknown;
  /**
   * Discriminator on structured refusals that are not "errors" in the usual
   * sense — notably the capability tier gate's `denied` payload, which explains in
   * plain words why an agent was not allowed to run something. A problem
   * document's `status` is the HTTP status, a number.
   */
  status?: string | number;
  /** Plain-language explanation carried by a structured refusal. */
  message?: string;
  /** On a permission refusal: whether asking a person could get past it. */
  approvable?: boolean;
  /** Machine-readable error code, e.g. `AUTH_REQUIRED` from the login gate. */
  code?: string;
}

/**
 * An HTTP error from the DorkOS API. Carries the original status code and
 * the parsed JSON body so callers can branch on `status === 409` to detect
 * conflicts and read `body.conflicts` for the structured conflict array.
 */
export class ApiError extends Error {
  /** The machine-readable failure code, when the server gave one. */
  public readonly code?: string;
  /** What failed validation, in Zod's flattened form, when the server said. */
  public readonly issues?: ProblemIssues;

  /**
   * Build a typed API error. The message and code are read from the body by
   * `readErrorBody` (`@dorkos/shared/problem`): a problem document, or the
   * login gate's `AUTH_REQUIRED`, which is not a problem on purpose.
   *
   * @param status - HTTP status code returned by the server.
   * @param body - Parsed JSON error body. Empty object when the response
   *   was not JSON-decodable.
   * @param message - The message, when the CLI has a better one than the body's.
   */
  constructor(
    public readonly status: number,
    public readonly body: ApiErrorBody,
    message?: string
  ) {
    const reading = readErrorBody(body, `HTTP ${status}`);
    super(message ?? reading.message);
    this.name = 'ApiError';
    if (reading.code !== undefined) this.code = reading.code;
    if (reading.issues !== undefined) this.issues = reading.issues;
  }
}

/** The env var a DorkOS turn names its own server in (`turn-reference-env.ts`). */
const SERVER_URL_ENV_VAR = 'DORKOS_API_URL';

/**
 * The origin in `DORKOS_API_URL`, when it is a plain `http` loopback origin
 * (`localhost`, `127.x.x.x` or `[::1]`, a port, no path), else `null`. A DorkOS
 * turn sets it to the server that started the turn, so a command the agent
 * runs reaches that server and not whichever one `config.json` names. Anything
 * else is ignored rather than dialled: this client sends the agent's token.
 */
function turnServerOrigin(): string | null {
  // eslint-disable-next-line no-restricted-syntax -- DORKOS_API_URL is injected into the spawned agent's env by the server, not CLI config
  const raw = process.env[SERVER_URL_ENV_VAR]?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(url.hostname);
  const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  return url.protocol === 'http:' && loopback && url.port !== '' && bare ? url.origin : null;
}

/**
 * The port in `DORKOS_PORT`, when it is set to a real port number, else `null`.
 * An operator verb runs before `cli.ts` fills in a default, so here it is only
 * ever a port the caller chose.
 */
function chosenPort(): string | null {
  // eslint-disable-next-line no-restricted-syntax -- DORKOS_PORT is the caller's own choice of server for this command
  const envPort = process.env.DORKOS_PORT?.trim();
  if (!envPort || !/^\d+$/.test(envPort)) return null;
  const port = Number(envPort);
  return port >= 1 && port <= 65535 ? String(port) : null;
}

/**
 * Resolve the DorkOS server base URL: the port the caller chose in
 * `DORKOS_PORT`, else the turn's own server (`DORKOS_API_URL`, loopback only)
 * when a DorkOS turn named one, else `~/.dork/config.json`, then the default,
 * always on `http://localhost`.
 *
 * A chosen port wins over the turn's server: an agent that names another
 * server on purpose (a test server, say) must reach that one, not be sent
 * silently back to the server that started its turn. A DorkOS turn never sets
 * `DORKOS_PORT` to anything but its own server's port, so turns that name no
 * port still reach their own server. A chosen port that IS the turn server's
 * dials the turn's exact address, not `localhost`, which may resolve to another
 * listener on the same port.
 *
 * @returns The base URL with no trailing slash (e.g. `http://localhost:4242`).
 */
export function getServerBaseUrl(): string {
  const port = chosenPort();
  const turnServer = turnServerOrigin();
  if (turnServer && (port === null || new URL(turnServer).port === port)) return turnServer;
  if (port) return `http://localhost:${port}`;

  const configPort = readConfigPort();
  return `http://localhost:${configPort ?? DEFAULT_PORT}`;
}

/**
 * Whether a call to `baseUrl` reaches the turn's own server, or no turn named
 * one. The agent token only means something to the server that minted it, so
 * it rides along only there.
 */
function reachesTurnServer(baseUrl: string): boolean {
  const turnServer = turnServerOrigin();
  return turnServer === null || baseUrl === turnServer;
}

/**
 * Read `server.port` from `~/.dork/config.json`. Returns `null` if the
 * file is missing, malformed, or has no numeric port set. Mirrors the
 * helper in `cleanup-command.ts`, kept independent so the two surfaces
 * can evolve separately.
 */
function readConfigPort(): number | null {
  const dorkHome = resolveDorkHome();
  try {
    const raw = fs.readFileSync(path.join(dorkHome, 'config.json'), 'utf-8');
    const config = JSON.parse(raw) as { server?: { port?: unknown } };
    const port = config?.server?.port;
    if (typeof port === 'number' && port > 0) return port;
  } catch {
    // Config missing or malformed — fall through to default.
  }
  return null;
}

/**
 * The identity headers to send with an API call.
 *
 * When DorkOS spawns an agent session it injects `DORKOS_AGENT_TOKEN` into the
 * process env, so a `dorkos` command the agent runs inherits it and can say who
 * it is. The server resolves the token to an agent identity and attributes the
 * resulting Activity events to that agent.
 *
 * The header remains attached to every call to the turn's own server so a command
 * cannot silently escape its inherited agent context. A route may use that
 * identity for attribution or refuse it at a stricter authority boundary. A call
 * the caller pointed at another server (see {@link getServerBaseUrl}) carries no
 * token: that server did not mint it. Absent the env var, nothing is sent.
 *
 * @param baseUrl - The server this call goes to.
 * @returns The identity header, or an empty object when no token is sent.
 */
function agentIdentityHeaders(baseUrl: string): Record<string, string> {
  // eslint-disable-next-line no-restricted-syntax -- DORKOS_AGENT_TOKEN is injected into the spawned agent's env by the server, not CLI config
  const token = process.env.DORKOS_AGENT_TOKEN?.trim();
  return token && reachesTurnServer(baseUrl) ? { 'X-DorkOS-Agent': token } : {};
}

/**
 * What a call made now does with this process's agent token: `none` when there
 * is no token, `sent` when the call carries it, and `withheld` when the caller
 * chose another server (`DORKOS_PORT`), which did not mint it. A withheld call
 * would go out under a saved key or no name at all.
 */
export function agentTokenUse(): 'none' | 'sent' | 'withheld' {
  // eslint-disable-next-line no-restricted-syntax -- DORKOS_AGENT_TOKEN is injected into the spawned agent's env by the server, not CLI config
  if (!process.env.DORKOS_AGENT_TOKEN?.trim()) return 'none';
  return 'X-DorkOS-Agent' in agentIdentityHeaders(getServerBaseUrl()) ? 'sent' : 'withheld';
}

/** Absolute path of the file the CLI reads a saved API key from. */
function apiKeyFilePath(): string {
  return path.join(resolveDorkHome(), API_KEY_FILE_NAME);
}

/**
 * Resolve the personal API key the CLI presents on `/api/*` calls.
 *
 * Follows the CLI's config precedence (env var, then the dork home, then
 * nothing). There is deliberately no config.json entry: raw secrets never live in
 * `config.json` (ADR-0315), so the key sits in its own file instead.
 *
 * Returns `null` when no key is available. Login-off read routes may accept that;
 * routes requiring a program identity return their own credential error.
 *
 * @returns The trimmed key, or `null` when neither source has one.
 */
export function resolveApiKey(): string | null {
  // eslint-disable-next-line no-restricted-syntax -- read at call time so a command can set it before dispatch
  const fromEnv = process.env[API_KEY_ENV_VAR]?.trim();
  if (fromEnv) return fromEnv;
  return readSavedApiKey();
}

/**
 * The key saved in `<dork home>/api-key`, the command line's own key, whether
 * or not `DORKOS_API_KEY` is set. The server runs that key at the lowest level
 * whatever its program row says, so `dorkos ask` tells it apart from any other.
 *
 * @returns The trimmed saved key, or `null` when the file is missing or empty.
 */
export function readSavedApiKey(): string | null {
  try {
    const fromFile = fs.readFileSync(apiKeyFilePath(), 'utf-8').trim();
    if (fromFile) return fromFile;
  } catch {
    // Missing or unreadable: this source simply has no key.
  }
  return null;
}

/** The `Authorization` header when a key is available, else nothing. */
function apiKeyHeaders(): Record<string, string> {
  const key = resolveApiKey();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/**
 * The codes a 401 that asks for a sign-in carries: the login gate's own
 * `AUTH_REQUIRED` (not a problem document, on purpose) and the problem code
 * `unauthenticated` other routes answer with.
 */
const LOGIN_GATE_CODES = new Set(['AUTH_REQUIRED', 'unauthenticated']);

/**
 * Turn the login gate's bare `Unauthorized` into something a person can act on.
 *
 * That gate's 401 means one thing: this instance has login turned on and the
 * call carried no key the server accepts. Say that, and say where the key comes
 * from. It is NOT the only 401 the API can answer — see the caller, which checks
 * the code before reaching for this.
 *
 * @param presentedKey - Whether the CLI actually sent a key (a rejected key and a
 *   missing key need different advice).
 * @param baseUrl - The server that answered, named so a call that reached the
 *   wrong server says so.
 * @returns The message to surface on stderr.
 */
function buildUnauthorizedMessage(presentedKey: boolean, baseUrl: string): string {
  const where =
    'Create one in DorkOS under Settings → Login & security → Programs, then either ' +
    `set ${API_KEY_ENV_VAR}=<your key> or save the key in ${apiKeyFilePath()} ` +
    '(and run `chmod 600` on it).';
  if (presentedKey) {
    return (
      `The DorkOS at ${baseUrl} did not accept your API key. It may have been revoked, ` +
      `or it may belong to a different instance. ${where}`
    );
  }
  return `The DorkOS at ${baseUrl} has login turned on, so the CLI needs your API key. ${where}`;
}

/**
 * Make a JSON HTTP call against the DorkOS server.
 *
 * Presents the personal API key from {@link resolveApiKey} as
 * `Authorization: Bearer <key>` when one is available, so a route can verify a
 * program identity or satisfy the login-on gate. A caller-supplied `Authorization`
 * header still wins (it is merged last).
 *
 * Throws an {@link ApiError} on non-2xx responses. The error carries the
 * full parsed body so callers can read structured fields like
 * `conflicts` (HTTP 409) or `errors` (HTTP 400). A `401` from the LOGIN GATE
 * gets its `error` rewritten to the actionable message from
 * {@link buildUnauthorizedMessage} while keeping the server's `code`, because
 * that gate's own body is just `Unauthorized`. A 401 carrying any other code
 * came from a route that explained itself and is passed through untouched.
 * Throws a generic `Error` with `code === 'ECONNREFUSED'` semantics if the
 * server is unreachable.
 *
 * @param method - HTTP method (e.g. `'GET'`, `'POST'`).
 * @param apiPath - Path on the server (must start with `/`).
 * @param body - Optional request body to JSON-encode.
 * @param headers - Extra request headers, merged last so a caller can add a
 *   one-off header (e.g. an approval token) without touching the defaults.
 * @returns The parsed JSON response body.
 */
export async function apiCall<T>(
  method: string,
  apiPath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<T> {
  const res = await apiRequest(method, apiPath, body, headers);

  // 204 No Content: nothing to parse — return undefined as T.
  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

/**
 * Make an HTTP call and hand back the raw {@link Response}, unparsed.
 *
 * The half of {@link apiCall} that does not assume JSON: credentials, the agent
 * identity header, unreachable-server wrapping and the {@link ApiError} mapping
 * are all identical, and only the body is left alone. It exists for the handful
 * of endpoints whose body is not a JSON document — a room export is JSONL, and
 * one of these can be a room's whole history, so it is streamed to disk rather
 * than buffered through `JSON.parse`.
 *
 * The response is only handed back on a 2xx: a failure is still raised as an
 * {@link ApiError} here, so no caller has to re-implement the error mapping to
 * get at a stream.
 *
 * @param method - HTTP method (e.g. `'GET'`, `'POST'`).
 * @param apiPath - Path on the server (must start with `/`).
 * @param body - Optional request body to JSON-encode.
 * @param headers - Extra request headers, merged last.
 * @param signal - Aborts the request and its body, e.g. on Ctrl-C while a stream is read.
 * @returns The successful response, body untouched.
 */
export async function apiRequest(
  method: string,
  apiPath: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal
): Promise<Response> {
  const baseUrl = getServerBaseUrl();
  const url = `${baseUrl}${apiPath}`;
  const keyHeaders = apiKeyHeaders();
  // Whether this request carried any bearer credential at all — ours or a
  // caller-supplied override (header names are case-insensitive over the wire).
  const presentedKey =
    'Authorization' in keyHeaders ||
    Object.keys(headers ?? {}).some((name) => name.toLowerCase() === 'authorization');

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...keyHeaders,
        ...agentIdentityHeaders(baseUrl),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot reach DorkOS server at ${url}: ${message}`, { cause: err });
  }

  if (!res.ok) {
    let parsed: ApiErrorBody;
    try {
      parsed = (await res.json()) as ApiErrorBody;
    } catch {
      parsed = { error: res.statusText };
    }
    // Only the LOGIN gate's 401 is rewritten. A route that answers 401 for its
    // own reason — an `X-DorkOS-Agent` token the server could not verify, which
    // every room address refuses since DOR-1361 — already said something true
    // and specific, and replacing it with "the CLI needs your API key" would
    // send an agent whose identity expired to mint the wrong credential.
    if (res.status === 401 && (parsed.code === undefined || LOGIN_GATE_CODES.has(parsed.code))) {
      throw new ApiError(res.status, parsed, buildUnauthorizedMessage(presentedKey, baseUrl));
    }
    throw new ApiError(res.status, parsed);
  }

  return res;
}
