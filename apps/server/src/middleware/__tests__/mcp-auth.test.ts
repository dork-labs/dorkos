import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// Mock env before importing the middleware.
vi.mock('../../env.js', () => ({
  env: {
    MCP_API_KEY: undefined as string | undefined,
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn(),
  },
}));

// The shared credential verifier (session cookie → per-user Better Auth API key).
// Mocked here so these unit tests can drive the per-user path without a live auth
// instance; the real end-to-end path is covered in mcp-auth.integration.test.ts.
vi.mock('../../services/core/auth/index.js', () => ({
  verifyRequestAuth: vi.fn(),
  hasAnyUser: vi.fn(() => false),
}));

// The per-instance local token (DOR-278). Mocked to a known value/path so the
// local-token acceptor and the helpful 401 body can be driven deterministically.
vi.mock('../../services/core/auth/mcp-local-token.js', () => ({
  getMcpLocalToken: vi.fn(),
  getMcpLocalTokenPath: vi.fn(),
}));

import type { IncomingMessage } from 'node:http';
import { honoMcpAuth, type McpAuthEnv, type McpAuthSurface } from '../mcp-auth.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { env } from '../../env.js';
import { configManager } from '../../services/core/config-manager.js';
import { verifyRequestAuth } from '../../services/core/auth/index.js';
import {
  getMcpLocalToken,
  getMcpLocalTokenPath,
} from '../../services/core/auth/mcp-local-token.js';

/** A valid local token (dork_mcp_local_ + 64 hex) the acceptor should accept. */
const LOCAL_TOKEN = `dork_mcp_local_${'a'.repeat(64)}`;
/** The resolved token file path the 401 body must name (never the value). */
const TOKEN_PATH = '/tmp/dork/mcp-local-token';

/**
 * Where a request came from (ADR 261015-125850 rule 1): the TCP peer, the
 * headers the classifier reads, and the listener that admitted it. The
 * default is a person at this computer.
 */
interface Origin {
  peerAddress: string;
  headers: Record<string, string>;
  ingress?: IngressKind;
}

/** A browser or client on this computer: loopback peer, loopback Host. */
const THIS_COMPUTER: Origin = { peerAddress: '127.0.0.1', headers: { host: 'localhost:4242' } };
/** A phone on the same Wi-Fi, through the Wi-Fi listener. */
const WIFI: Origin = {
  peerAddress: '192.168.1.31',
  headers: { host: '192.168.1.20:4243' },
  ingress: 'wifi',
};
/** The own tunnel: a loopback socket, but marked by its listener. */
const OWN_TUNNEL: Origin = { ...THIS_COMPUTER, ingress: 'own-tunnel' };
/** A proxy on this host that adds a forwarding header. */
const FORWARDED: Origin = {
  peerAddress: '127.0.0.1',
  headers: { host: 'localhost:4242', 'x-forwarded-for': '203.0.113.9' },
};
/** The session relay. */
const RELAYED: Origin = { ...THIS_COMPUTER, ingress: 'relay' };

/** The request facts a case sends through the credential check. */
interface Request {
  headers: Record<string, string>;
  body?: unknown;
  method: string;
  from?: Origin;
  /** The request path and query; `/` by default. */
  path?: string;
}

/** What the check decided, as a case reads it. */
interface Response {
  statusCode?: number;
  body?: unknown;
  /**
   * Who the check recorded. Not decoration: the middleware records the person it
   * verified so a capability can act as THEM rather than as the install owner
   * (`CapabilityInvocationContext.userId`).
   */
  locals: { user?: RequestUser; mcpPeer?: string };
}

/** Called when the check lets the request on. */
type NextFunction = () => void;

/**
 * Drive one request through {@link honoMcpAuth} on a bare Hono app, with the
 * body as the chain parsed it, and report the decision in the shape the cases
 * read: `next` called and `locals` filled when it let the request on, the
 * status and body when it refused.
 */
function authFor(surface: McpAuthSurface) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const app = new Hono<McpAuthEnv>();
    app.use(async (c, onward) => {
      if (req.body !== undefined) c.set('body', req.body);
      await onward();
    });
    app.all('/', honoMcpAuth(surface), (c) => {
      const user = c.get('user');
      if (user) res.locals.user = user;
      if (c.get('mcpPeer')) res.locals.mcpPeer = c.get('mcpPeer');
      next();
      return c.body(null, 204);
    });
    const from = req.from ?? THIS_COMPUTER;
    const headers = { ...from.headers, ...req.headers };
    const incoming = {
      headers,
      socket: { remoteAddress: from.peerAddress },
    } as unknown as IncomingMessage;
    if (from.ingress) markIngress(incoming, from.ingress);
    const answer = await app.request(
      req.path ?? '/',
      { method: req.method, headers },
      { incoming }
    );
    if (answer.status !== 204) {
      res.statusCode = answer.status;
      res.body = await answer.json();
    }
  };
}

const mcpAuth = authFor('mcp');
const a2aAuth = authFor('a2a');

function createMockReq(
  opts: { authHeader?: string; body?: unknown; method?: string; from?: Origin } = {}
): Request {
  return {
    headers: opts.authHeader ? { authorization: opts.authHeader } : {},
    body: opts.body,
    method: opts.method ?? 'POST',
    from: opts.from,
  };
}

function createMockRes(): Response {
  return { locals: {} };
}

/** Mock configManager.get keyed by the two keys the middleware reads. */
function mockConfig(opts: { mcpApiKey?: string | null; authEnabled?: boolean }): void {
  vi.mocked(configManager.get).mockImplementation((key: string) => {
    if (key === 'mcp') return { apiKey: opts.mcpApiKey ?? null } as never;
    if (key === 'auth') return { enabled: opts.authEnabled ?? false } as never;
    return undefined as never;
  });
}

/** A JSON-RPC message body for a given method (+ optional tools/call tool name). */
function rpc(method: string, toolName?: string): Record<string, unknown> {
  const msg: Record<string, unknown> = { jsonrpc: '2.0', method, id: 1 };
  if (method === 'tools/call' && toolName) msg.params = { name: toolName };
  return msg;
}

beforeEach(() => {
  (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = undefined;
  vi.mocked(configManager.get).mockReturnValue(undefined);
  // No identity by default — the per-user path is opt-in per test.
  vi.mocked(verifyRequestAuth).mockResolvedValue(null);
  // Login-off default: the local token exists and its path is known.
  vi.mocked(getMcpLocalToken).mockReturnValue(LOCAL_TOKEN);
  vi.mocked(getMcpLocalTokenPath).mockReturnValue(TOKEN_PATH);
});

describe('honoMcpAuth — surface "mcp", login off', () => {
  const DISCOVERY = [
    'initialize',
    'ping',
    'tools/list',
    'resources/list',
    'resources/templates/list',
    'prompts/list',
    'notifications/initialized',
  ];

  it.each(DISCOVERY)('allows the discovery/handshake method %s tokenless', async (method) => {
    // Discovery + handshake stay tokenless so curl demos work with no config.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: rpc(method) }) as Request, res as Response, next);
    expect(next).toHaveBeenCalled();
  });

  it('allows a read-only tools/call (ping) tokenless', async () => {
    // A read-only tool in the carve-out needs no token.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'ping') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('allows a read-only tools/call (marketplace_search) tokenless', async () => {
    // The marketplace read-only tools register only with marketplace deps but
    // are equally part of the carve-out.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'marketplace_search') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('401s a mutating tools/call (create_extension) tokenless', async () => {
    // The RCE-adjacent extension tools must be gated.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'create_extension') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('allows a mutating tools/call (create_extension) WITH the local token', async () => {
    // The local token unlocks the guarded tools.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('401s a mutating tools/call (relay_enable_adapter) tokenless', async () => {
    // Mutating relay tools must be gated.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'relay_enable_adapter') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s an unknown tools/call tokenless (fail-closed on unknown tools)', async () => {
    // A tool not in the read-only set defaults to guarded.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'some_new_tool') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s resources/read tokenless (data reads are gated)', async () => {
    // Session/agent/skill data is fail-closed even though resources/list is open.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: rpc('resources/read') }) as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s an unknown method tokenless (fail-closed)', async () => {
    // Any unrecognized method is guarded.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('completion/complete') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s a mixed batch (read-only + mutating)', async () => {
    // A batch passes only if EVERY element passes; one guarded element sinks it.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        body: [rpc('tools/call', 'ping'), rpc('tools/call', 'create_extension')],
      }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('allows an all-read-only batch tokenless', async () => {
    // Every element is in the carve-out, so the whole batch passes.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        body: [rpc('tools/list'), rpc('tools/call', 'ping'), rpc('tools/call', 'get_server_info')],
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('401s an empty/undefined body (unparseable)', async () => {
    // A missing parsed body fails closed.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: undefined }) as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s a non-object body (unparseable garbage)', async () => {
    // A stray string body is not a JSON-RPC message → fail closed.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: 'not json' }) as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s an empty batch (fail-closed)', async () => {
    // An empty array is not a set of allowed messages.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: [] }) as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

describe('honoMcpAuth — surface "mcp", login off, each acceptor authorizes a mutating call', () => {
  it('accepts the env MCP_API_KEY on a mutating call', async () => {
    // Acceptor 1: static env override.
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer env-key',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    // Let on, and named for the audit log as the peer it is, never the owner (DOR-5313).
    expect(res.locals).toEqual({ mcpPeer: 'override-key' });
  });

  it('treats a whitespace-only MCP_API_KEY as unset (local token still authorizes)', async () => {
    // Trim-for-presence: a whitespace-only env var must not activate acceptor 1
    // — the local token (acceptor 4) still authorizes a mutating call.
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = '   ';
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('accepts a per-user identity on a mutating call', async () => {
    // Acceptor 2: shared verifier resolves an identity.
    mockConfig({ authEnabled: false });
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'relay_enable_adapter') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    // And it RECORDS who that was. Accepting the request and forgetting the
    // person is how a downstream capability came to treat "authenticated" as
    // "the install owner" (`CapabilityInvocationContext.userId`).
    expect(res.locals?.user).toEqual({ userId: 'owner-1', credential: 'api-key' });
  });

  it('leaves no person recorded when it admits a call on a token alone', async () => {
    // The complement, and the half that matters for the capability surfaces: a
    // local-token call names nobody, and `res.locals.user` must stay empty so a
    // login-on caller downstream is refused rather than promoted to the owner.
    mockConfig({ authEnabled: false });
    vi.mocked(verifyRequestAuth).mockResolvedValue(null);
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        body: rpc('tools/call', 'relay_enable_adapter'),
        authHeader: `Bearer ${LOCAL_TOKEN}`,
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(res.locals?.user).toBeUndefined();
  });

  it('accepts the legacy config mcp.apiKey on a mutating call', async () => {
    // Acceptor 3: not-yet-seeded legacy compat key.
    mockConfig({ mcpApiKey: 'dork_mcp_legacy', authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer dork_mcp_legacy',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(res.locals).toEqual({ mcpPeer: 'legacy-key' });
  });

  it('accepts the local token on a mutating call', async () => {
    // Acceptor 4: the per-instance local token (the passthrough replacement).
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'relay_enable_adapter'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('rejects a same-length wrong token (constant-time compare stays closed)', async () => {
    // A wrong token of the same length must not slip through.
    mockConfig({ authEnabled: false });
    const wrong = `dork_mcp_local_${'b'.repeat(64)}`;
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${wrong}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

describe('honoMcpAuth — the API-key lookup is skipped only for the local token', () => {
  // Acceptor 2 runs before acceptors 3 and 4, and stays there: it is the only
  // place `/mcp` learns WHO is calling. What changed is that when the bearer is
  // this instance's own local token — minted into a 0600 file, never written to
  // the `apikey` table — the verifier is told not to bother asking the apiKey
  // plugin. That lookup could only fail, and better-auth logs its own untagged
  // `error` line on the way to failing, ~4 per agent turn once `/mcp` is wired
  // into a session. The cookie half still runs, so nothing about who is allowed
  // in, or who gets recorded, moves.

  // The file-level `beforeEach` re-arms the mock's implementation but keeps its
  // call history; these assertions are about the arguments of THIS request.
  beforeEach(() => vi.mocked(verifyRequestAuth).mockClear());

  it('tells the verifier the bearer is not an API key when it is the local token', async () => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(verifyRequestAuth).toHaveBeenCalledWith(expect.anything(), {
      bearerIsNotAnApiKey: true,
    });
  });

  it('does NOT skip it for a bearer that could be a per-user key', async () => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer some_user_key',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(verifyRequestAuth).toHaveBeenCalledWith(expect.anything(), {});
  });

  it('does NOT skip it for the legacy config key, which seeding stores AS a Better Auth key', async () => {
    // `seedLegacyMcpApiKey` inserts that exact value into the `apikey` table, so
    // the legacy bearer really can resolve to a person. Skipping the lookup here
    // would silently drop `res.locals.user` for them.
    mockConfig({ mcpApiKey: 'dork_mcp_legacy', authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer dork_mcp_legacy',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(verifyRequestAuth).toHaveBeenCalledWith(expect.anything(), {});
  });

  it('does NOT skip it when login is on, where the local token is inactive anyway', async () => {
    // ADR-0320: acceptor 4 does not apply in login-on mode, so neither does the
    // hint — a stale local token presented there is a real auth failure and the
    // log line it produces is signal.
    mockConfig({ authEnabled: true });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(verifyRequestAuth).toHaveBeenCalledWith(expect.anything(), {});
  });

  it('still records a cookie identity when the bearer is the local token', async () => {
    // The half a straight acceptor reorder would have broken: acceptor 2 keeps
    // its priority, so a request carrying both still resolves to the person.
    mockConfig({ authEnabled: false });
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'cookie' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'relay_enable_adapter'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(res.locals?.user).toEqual({ userId: 'owner-1', credential: 'cookie' });
  });

  it('does not consult the local token at all when the env key already matched', async () => {
    // Acceptor 1 short-circuits before anything else, including the verifier.
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer env-key',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(verifyRequestAuth).not.toHaveBeenCalled();
  });
});

describe('honoMcpAuth — helpful 401 body', () => {
  it('names the token file path and the Authorization: Bearer header, never the token value', async () => {
    // The 401 must be a dead-end that helps, without leaking the secret.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'create_extension') }) as Request,
      res as Response,
      next
    );
    expect(res.statusCode).toBe(401);
    const body = res.body as {
      jsonrpc: string;
      error: { code: number; message: string };
      id: null;
    };
    expect(body.jsonrpc).toBe('2.0');
    expect(body.error.code).toBe(-32001);
    expect(body.id).toBeNull();
    expect(body.error.message).toContain(TOKEN_PATH);
    expect(body.error.message).toContain('Authorization: Bearer');
    // The card lives in the Tools tab — the message must point there exactly.
    expect(body.error.message).toContain(
      'Settings → Advanced → Tools → Connect other apps to DorkOS'
    );
    expect(body.error.message).not.toContain(LOCAL_TOKEN);
  });
});

describe('honoMcpAuth — the key refusal points where keys really are (QA S2)', () => {
  const LOGIN_ON =
    'Unauthorized. Send a personal API key as "Authorization: Bearer <key>". ' +
    'Create one in DorkOS: Settings → Login & security → API keys.';
  const LOGIN_OFF =
    'Unauthorized. Other devices need a personal API key. ' +
    'In DorkOS, open Settings → Login & security, turn on "Ask for a password on this computer too", ' +
    'then create a key under API keys. Send it as "Authorization: Bearer <key>".';
  const SERVER_KEY = 'Unauthorized. Send this server\'s API key as "Authorization: Bearer <key>".';

  async function refusalTo(from: Origin, surface: McpAuthSurface = 'mcp'): Promise<string> {
    const res = createMockRes();
    await authFor(surface)(
      createMockReq({ body: rpc('tools/call', 'create_extension'), from }),
      res,
      vi.fn() as NextFunction
    );
    expect(res.statusCode).toBe(401);
    return (res.body as { error: { message: string } }).error.message;
  }

  it('tells another device to create a key under Login & security when login is on', async () => {
    mockConfig({ authEnabled: true });
    expect(await refusalTo(WIFI)).toBe(LOGIN_ON);
    expect(await refusalTo(WIFI, 'a2a')).toBe(LOGIN_ON);
  });

  it('tells another device to turn login on first when it is off', async () => {
    mockConfig({ authEnabled: false });
    expect(await refusalTo(WIFI)).toBe(LOGIN_OFF);
    expect(await refusalTo(WIFI, 'a2a')).toBe(LOGIN_OFF);
  });

  it('names the server key, and no Settings page, where MCP_API_KEY is the credential', async () => {
    // At this computer with no password asked, MCP_API_KEY replaces the local token.
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    vi.mocked(getMcpLocalToken).mockReturnValue(null);
    vi.mocked(getMcpLocalTokenPath).mockReturnValue(null);
    mockConfig({ authEnabled: false });
    expect(await refusalTo(THIS_COMPUTER)).toBe(SERVER_KEY);
    expect(await refusalTo(THIS_COMPUTER, 'a2a')).toBe(SERVER_KEY);
  });

  it('never offers the server key to another device, which only a personal key admits', async () => {
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    vi.mocked(getMcpLocalToken).mockReturnValue(null);
    vi.mocked(getMcpLocalTokenPath).mockReturnValue(null);
    mockConfig({ authEnabled: false });
    expect(await refusalTo(WIFI)).toBe(LOGIN_OFF);
  });
});

describe('honoMcpAuth — surface "a2a", login off', () => {
  it('allows an agent-card GET tokenless', async () => {
    // Card discovery is rate-limited public metadata, the tools/list analogue.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(createMockReq({ method: 'GET' }) as Request, res as Response, next);
    expect(next).toHaveBeenCalled();
  });

  it('401s a JSON-RPC POST tokenless (execution is always gated)', async () => {
    // A2A execution has no read/write annotation to carve on, so it is gated.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(
      createMockReq({ method: 'POST', body: rpc('message/send') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('allows a JSON-RPC POST WITH the local token', async () => {
    // The same local token gates A2A execution too.
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(
      createMockReq({
        method: 'POST',
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('message/send'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });
});

/**
 * Login is no longer one switch (ADR 261015-125850 rules 1 to 3): with "Ask for
 * a password on this computer too" off, only a person at this computer gets
 * the local token and the tokenless paths. Every other device needs a key.
 */
describe('honoMcpAuth — another device needs a key even with the password off', () => {
  const OTHER_DEVICES: Array<[string, Origin]> = [
    ['a phone on the Wi-Fi', WIFI],
    ['the own tunnel', OWN_TUNNEL],
    ['a same-host proxy that forwards', FORWARDED],
  ];

  it.each(OTHER_DEVICES)('401s tokenless discovery from %s', async (_name, from) => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(createMockReq({ body: rpc('tools/list'), from }), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it.each(OTHER_DEVICES)('does not accept the local token from %s', async (_name, from) => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
        from,
      }),
      res,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it.each(OTHER_DEVICES)('401s a tokenless a2a card GET from %s', async (_name, from) => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(createMockReq({ method: 'GET', from }), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('accepts a per-user key from another device', async () => {
    mockConfig({ authEnabled: false });
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer user-key',
        body: rpc('tools/call', 'create_extension'),
        from: WIFI,
      }),
      res,
      next
    );
    expect(next).toHaveBeenCalled();
    expect(res.locals.user).toEqual({ userId: 'owner-1', credential: 'api-key' });
  });

  it.each([
    ['the own tunnel', OWN_TUNNEL],
    ['managed remote access', { ...THIS_COMPUTER, ingress: 'managed' } as Origin],
    ['a phone on the Wi-Fi', WIFI],
    ['a forwarding proxy', FORWARDED],
  ])(
    'never takes a sign-in cookie from %s, on /mcp or /a2a: only a key (DOR-3650)',
    async (_where, from) => {
      mockConfig({ authEnabled: false });
      for (const auth of [mcpAuth, a2aAuth]) {
        vi.mocked(verifyRequestAuth).mockClear();
        await auth(
          createMockReq({ authHeader: 'Bearer user-key', body: rpc('tools/list'), from }),
          createMockRes(),
          vi.fn() as NextFunction
        );
        expect(verifyRequestAuth).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ ignoreSessionCookie: true })
        );
      }
    }
  );

  it.each(['/?key=k', '/?api_key=k', '/?token=k', '/?x=1&Authorization=k'])(
    'refuses a key in the address %s, so it never lands in a tunnel log (DOR-3650)',
    async (path) => {
      mockConfig({ authEnabled: false });
      vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
      const next = vi.fn() as NextFunction;
      const res = createMockRes();
      for (const auth of [mcpAuth, a2aAuth]) {
        await auth(
          { ...createMockReq({ authHeader: 'Bearer user-key', from: OWN_TUNNEL }), path },
          res,
          next
        );
        expect(res.statusCode).toBe(401);
      }
      expect(next).not.toHaveBeenCalled();
    }
  );

  it('still reads a sign-in cookie at this computer', async () => {
    mockConfig({ authEnabled: true });
    vi.mocked(verifyRequestAuth).mockClear();
    await mcpAuth(
      createMockReq({ body: rpc('tools/list') }),
      createMockRes(),
      vi.fn() as NextFunction
    );
    expect(verifyRequestAuth).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ ignoreSessionCookie: true })
    );
  });

  it('names the personal key, not the local token file, in the 401 to another device', async () => {
    mockConfig({ authEnabled: false });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'create_extension'), from: WIFI }),
      res,
      next
    );
    const message = (res.body as { error: { message: string } }).error.message;
    expect(message).not.toContain(TOKEN_PATH);
    expect(message).toContain('personal API key');
  });

  it('refuses a relayed caller before any credential, even the env key', async () => {
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    mockConfig({ authEnabled: false });
    vi.mocked(verifyRequestAuth).mockClear();
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ authHeader: 'Bearer env-key', body: rpc('tools/list'), from: RELAYED }),
      res,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(verifyRequestAuth).not.toHaveBeenCalled();
  });
});

describe('honoMcpAuth — login ON (both surfaces)', () => {
  beforeEach(() => {
    // Login on: the local token is inactive (not resolved), so no path either.
    vi.mocked(getMcpLocalToken).mockReturnValue(null);
    vi.mocked(getMcpLocalTokenPath).mockReturnValue(null);
    mockConfig({ authEnabled: true });
  });

  it('401s an unauthenticated mcp request (no tokenless path)', async () => {
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ body: rpc('tools/call', 'ping') }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('401s an unauthenticated a2a GET (card discovery closed when login is on)', async () => {
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(createMockReq({ method: 'GET' }) as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('does NOT accept the local token when login is on', async () => {
    // Even a valid-looking local token must be rejected in login-on mode.
    vi.mocked(getMcpLocalToken).mockReturnValue(LOCAL_TOKEN); // as if it existed
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: `Bearer ${LOCAL_TOKEN}`,
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('accepts the env key when login is on', async () => {
    (env as { MCP_API_KEY: string | undefined }).MCP_API_KEY = 'env-key';
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ authHeader: 'Bearer env-key', body: rpc('tools/call', 'ping') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('accepts a per-user identity when login is on', async () => {
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({ authHeader: 'Bearer user-key', body: rpc('tools/call', 'ping') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('accepts the legacy key when login is on', async () => {
    mockConfig({ mcpApiKey: 'dork_mcp_legacy', authEnabled: true });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await mcpAuth(
      createMockReq({
        authHeader: 'Bearer dork_mcp_legacy',
        body: rpc('tools/call', 'create_extension'),
      }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });

  it('accepts a per-user identity on an a2a POST when login is on', async () => {
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    const next = vi.fn() as NextFunction;
    const res = createMockRes();
    await a2aAuth(
      createMockReq({ method: 'POST', body: rpc('message/send') }) as Request,
      res as Response,
      next
    );
    expect(next).toHaveBeenCalled();
  });
});

/**
 * The Hono adapter `/mcp` runs behind (`routes/mcp.ts`). The policy is the one
 * the cases above drive; these pin what the adapter adds: it reads the body the
 * chain parsed, answers the same 401, and records the caller on `c.var`.
 */
describe('honoMcpAuth — the Hono adapter', () => {
  /** A request through the adapter, with `body` as the chain parsed it. */
  async function through(
    body: unknown,
    authorization?: string
  ): Promise<{ status: number; json: unknown; seen?: Record<string, unknown> }> {
    let seen: Record<string, unknown> | undefined;
    const app = new Hono<McpAuthEnv>();
    app.use(async (c, next) => {
      if (body !== undefined) c.set('body', body);
      await next();
    });
    app.post('/mcp', honoMcpAuth('mcp'), (c) => {
      seen = { user: c.get('user'), mcpPeer: c.get('mcpPeer') };
      return c.json({ ok: true });
    });
    const headers: Record<string, string> = { host: 'localhost:4242' };
    if (authorization) headers.authorization = authorization;
    const res = await app.request(
      '/mcp',
      { method: 'POST', headers },
      { incoming: { headers, socket: { remoteAddress: '127.0.0.1' } } }
    );
    return { status: res.status, json: await res.json(), seen };
  }

  it('lets a tokenless discovery call through on the parsed body', async () => {
    mockConfig({ authEnabled: false });
    const res = await through(rpc('tools/list'));
    expect(res.status).toBe(200);
    expect(res.seen).toEqual({ user: undefined, mcpPeer: undefined });
  });

  it('answers a tokenless mutating call with the helpful 401 and records nobody', async () => {
    mockConfig({ authEnabled: false });
    const res = await through(rpc('tools/call', 'create_extension'));
    expect(res.status).toBe(401);
    expect(res.json).toMatchObject({ jsonrpc: '2.0', error: { code: -32001 }, id: null });
    expect(res.seen).toBeUndefined();
  });

  it('refuses an unparsed body: no body is never a discovery call', async () => {
    mockConfig({ authEnabled: false });
    const res = await through(undefined);
    expect(res.status).toBe(401);
  });

  it('names the local-token caller for the audit log', async () => {
    mockConfig({ authEnabled: false });
    const res = await through(rpc('tools/call', 'create_extension'), `Bearer ${LOCAL_TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.seen).toEqual({ user: undefined, mcpPeer: 'local-token' });
  });

  it('records the person a credential proved', async () => {
    vi.mocked(verifyRequestAuth).mockResolvedValue({ userId: 'owner-1', credential: 'api-key' });
    mockConfig({ authEnabled: true });
    const res = await through(rpc('tools/call', 'create_extension'), 'Bearer some-user-key');
    expect(res.status).toBe(200);
    expect(res.seen).toEqual({
      user: { userId: 'owner-1', credential: 'api-key' },
      mcpPeer: undefined,
    });
  });
});
