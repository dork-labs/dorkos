# Authentication Guide

## Overview

DorkOS has one identity core — [Better Auth](https://better-auth.com) — embedded in two independent instances: a **local** instance in `apps/server` (optional single-owner login for self-hosted servers) and a **cloud** instance in `apps/site` (durable "DorkOS accounts" that local instances device-link to). This guide covers the local instance in depth (the P1 foundation) and points forward to the cloud instance (P2). The two share the library but never share a database and never migrate identities between them.

## Key Files

| Concept                                    | Location                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local Better Auth instance                 | `apps/server/src/services/core/auth/index.ts`                                                                                                           |
| Session gate (the request gate)            | `apps/server/src/services/core/auth/session-gate.ts`                                                                                                    |
| Who the owner is                           | `apps/server/src/services/core/auth/accounts.ts`                                                                                                        |
| Which author id the owner IS               | `apps/server/src/routes/room-caller.ts`                                                                                                                 |
| Exposure guard (tunnel / bind)             | `apps/server/src/services/core/auth/exposure-guard.ts`                                                                                                  |
| Legacy MCP key seeding                     | `apps/server/src/services/core/auth/seed-legacy-mcp-key.ts`                                                                                             |
| One-time reset token (DOR-1707)            | `apps/server/src/services/core/auth/reset-token.ts`                                                                                                     |
| MCP auth middleware (4-tier)               | `apps/server/src/middleware/mcp-auth.ts`                                                                                                                |
| Trusted-origin resolver (CSRF)             | `apps/server/src/lib/trusted-origins.ts`                                                                                                                |
| Auth SQLite schema                         | `packages/db/src/schema/auth.ts`                                                                                                                        |
| `auth.enabled` + `cloud.*` config          | `packages/shared/src/config-schema.ts`                                                                                                                  |
| Config migrations + upgrade floor          | `apps/server/src/services/core/config-migrations/`, `apps/server/src/services/core/config/upgrade-floor.ts` (the 0.49–0.51 auth migrations are retired) |
| CLI `dorkos auth <enable\|reset-password>` | `packages/cli/src/commands/auth-dispatcher.ts`                                                                                                          |
| Client auth slice                          | `apps/client/src/layers/features/auth/`                                                                                                                 |
| Cloud Better Auth instance (P2)            | `apps/site/src/lib/auth.ts`                                                                                                                             |
| Cloud device-link client (P2)              | `apps/server/src/services/core/auth/cloud-link.ts`                                                                                                      |

## When to Use What

| You need to…                                         | Use                                                                         |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| Gate a new `/api/*` route behind login               | Nothing — the app-wide `sessionGate` already covers `/api/*`                |
| Read the authenticated user in a handler             | `c.var.user` (`{ userId }`), set by the gate on success                     |
| Verify a credential outside the gate                 | `verifyRequestAuth(request)` (cookie → Bearer API key, one path)            |
| Decide whether an instance may be exposed            | `canExpose()` / `isExposureAllowed(state)`                                  |
| Check whether an owner account exists                | `hasAnyUser()`                                                              |
| Read who the owner is (id + name)                    | `readOwnerAccount()`                                                        |
| Ask whether an AUTHOR is the owner                   | The injected `isOwnerAuthor(authorId)` — never `kind`                       |
| Accept a machine credential on `/mcp`                | `honoMcpAuth` (env override → user key → legacy → local token; fail-closed) |
| Create the owner from a machine (no server, no SMTP) | `dorkos auth enable`                                                        |
| Reset a lost owner password                          | `dorkos auth reset-password`                                                |

## Core Patterns

### The one gate, read per request

The gate is decided per request, not by one global login flag. `gateAccessFor` in `apps/server/src/services/core/auth/gate-policy.ts` classifies where the caller came from, then `decideSessionGate` applies that answer to gated paths:

| Request                                                                                    | Gate policy                                                         |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| This computer                                                                              | Open unless `auth.enabled` asks for a password here too             |
| Another device, including a device on the network, a tunnel, a proxy or a container's port | Credential required                                                 |
| Hub                                                                                        | Credential required                                                 |
| Agent computer                                                                             | A local caller needs an agent credential; other callers are refused |
| Session relay                                                                              | Refused by this gate; the relay has its own chat-only path          |

`session-gate.ts` also keeps exempt login/health/static paths reachable. On an open request it can still record a verified browser session with the app's person proof; open does not mean that every program is the person. Person-only writes use `personSessionRequired`, which requires a browser session once an owner exists even on this computer with `auth.enabled: false`. An API key is not that browser session. Changing the local password setting is read per request and needs no restart.

The gate runs as one step in the Hono chain (`http/api-chain.ts`), **after** body parsing, **before** the first API route, setting `c.var.user` on success. Better Auth answers before it, from the same chain. Every request runs the chain — `/mcp`, `/a2a`, `/.well-known`, and the app's own files, not only `/api` — so `/mcp`'s auth is covered by the same gate.

#### Health is exempt; deep health is not

`isExemptPath` exempts `/api/health` **and everything under it**, because a load balancer, the desktop shell, and the tunnel all have to reach the liveness probe before anyone can sign in. `GET /api/health/deep` wears the same prefix and is a different thing: it reports how many rooms, chat integrations, and agents this machine has and which of them are broken. So it is carved back out of the exemption by `isGatedHealthPath`, and it needs the owner's credential like any other route.

**A carve-out out of a prefix exemption has to match the way the router matches, not the way the string looks.** Hono's router matches case-sensitively, but the server ran on Express for years, where `/api/health/deep/`, `/api/health/deep//`, and `/API/health/deep` all reached the same handler. The gate still normalizes case itself rather than trusting the router's case rule, so an exact-string carve-out would catch only the first spelling while the others miss it, fall through to the `/api/health/` exemption, and return the full report with no credential. `isGatedHealthPath` therefore collapses repeated slashes, strips trailing ones, and compares as a prefix (case is already normalized by the caller). Add a path to `GATED_HEALTH_PATHS` rather than writing a second comparison, and cover the alternate spellings in `session-gate.test.ts`.

### One verification path

`verifyRequestAuth(req)` is the single credential resolver: it tries the Better Auth **session cookie** first (the cookie cache keeps hot paths like SSE reconnect off the DB), then a per-user **API key** presented as `Authorization: Bearer <key>`. It never throws — a malformed cookie or a revoked key resolves to `null` (fail closed). Both the session gate and the MCP middleware reuse it, so there is exactly one place credentials are checked.

### Owner-only registration

The auth instance is always mounted (even when `auth.enabled` is `false`) so the enable-login flow can create the owner before flipping the flag. A `databaseHooks.user.create.before` hook enforces the policy: sign-up succeeds only while the `user` table is empty, and the first user is stamped `role: 'owner'`. Every later sign-up throws `FORBIDDEN` / `REGISTRATION_CLOSED`.

**This holds until equal accounts land.** Spec `community-server` decision D6 (cited in code as "ADR 260727-184933 D6") keeps the local install single-user today: nobody else holds an account on the machine that runs your agents and spends your model quota, and multi-user lives in the space server (`services/spaces`, packaged by `apps/space`), whose model the private space joins as a tenant after launch (ADR `261122-173853`). ADR 261006-235239 (equal accounts, Owner/Admin/Member/Guest) retires that rule as after-launch work, and ADR 261006-235238 merges the two servers. Do not reopen registration piecemeal; it reopens with access levels.

### There are no access levels here, and there is no gate for them

A local install has exactly one person, so it has nothing to grant and nothing to withhold. `sessionGate` answers the only question there is ("is this the owner"), and every route behind it is the owner's. Community roles (`owner` / `admin` / `member`, the code names for what the vision now calls access levels) belong to the space server (`services/spaces`), which has a roster; see D7. Do not add a role or access-level model to this app. ("Role" in the vision now means the job on a profile, its role and responsibilities, which is also roadmap.)

### The owner is an identity, not a column

`findOwnerAccount(db)` returns **the earliest account, unconditionally** — `ORDER BY created_at ASC LIMIT 1`, no `role` in the query.

It used to prefer the row stamped `role: 'owner'` with the earliest row as a fallback, which was worse than either rule alone: a state where the owner's stamp was blanked and a second row carried one satisfied the first query and never reached the fallback, so it handed the whole install to the wrong account. Creation order is what the registration policy actually guarantees, so it is the only thing worth reading — and no write to `user.role` can move ownership.

### Room authorization asks who the OWNER is, never whether an author is human

The rooms domain read `kind === 'human'` in three places and meant "is the operator". Those were the same question only while the `authors` table held exactly one human author, and **it will not** — joining a community fills it with other humans, cached remote members whose messages you hold (D6). Reading `kind` would then hand the operator's powers to every one of them, on your own machine, with no second account anywhere.

`RoomService` takes an injected `isOwnerAuthor(authorId)`, wired in `services/rooms/index.ts` from `readOwnerAccount()` and resolved by `AuthorRegistry.isOwner`. It is injected rather than read here because whether an account exists is not a room's business to know. Two modes, one meaning:

- **No owner account:** the unbound `'local'` human author is the owner. With no accounts there is nobody else it could be, which is what keeps the default posture identical.
- **An owner account exists:** the author bound to `user:<ownerUserId>` is the owner, and nobody else is — not another human, not an agent, not the system author.

The predicate is strictly narrower than the old one (`isOwner` returns `false` for anything that is not a human author), so no agent's behavior changed in either direction.

### The `'local'` author binds to the owner's account, in place

A human author's natural key is `user:<betterAuthUserId>` — opaque, free of personal data, and stable across the person changing their email or their name. The single pre-account author (natural key `'local'`) is rebound onto the owner's account by `AuthorRegistry.bindOwner`, which is **one UPDATE that does not change the opaque `id`**. Every `room_entries.author_id`, every `room_members` row and every read cursor keeps pointing at the same author, so nothing is migrated and nothing is rewritten.

**It does not write `display_name`, and that is deliberate.** There is one name column per author, so writing the account name would not label the owner going forward — it would relabel every message they had ever written, retroactively, the moment they turned login on. Under D6 the owner is the only person who reads their own roster, so `'You'` stays right forever. (`specs/invites` §17 #5 asked whether the rename was acceptable; D6 answers no.)

`resolveCaller` (`routes/room-caller.ts`) is the only caller, and it runs the rebind on the owner's first request after the account exists. That is what covers **both** ways an owner is created: the web enable-login flow, and `dorkos auth enable`, which runs in its own process and has no server hook to fire. Its no-session branch resolves the owner too, rather than minting a fresh `'local'` author — otherwise turning **Require login** back off would strand every room, membership and cursor behind an author id nothing points at.

That no-session read reaches the owner only for a request the gate classifies as this computer, with "Ask for a password on this computer too" off (DOR-5534). `room-caller.ts` does not read the request's class itself: the gate refuses a request from the network or a tunnel that carries no sign-in, and an agent header that does not verify is refused before any branch. `routes/__tests__/room-entries-read-this-computer-only.test.ts` drives the real gate to pin the allowed read at this computer and its refusals: the network, both kinds of tunnel, and an unverified agent header. A valid agent header reads as its agent, not the owner (the V7 table in `routes/__tests__/room-caller-person-session.test.ts`).

### Exposure guard: BOTH facts required

An instance may be exposed beyond localhost — an ngrok tunnel, or a non-loopback `app.listen` bind — only when `auth.enabled` **and** an owner account exists. Requiring both is deliberate: `auth.enabled: false` means the gate never runs, so even with users on disk the API is open, and exposure must stay blocked.

```typescript
export function isExposureAllowed(state: ExposureState): boolean {
  return state.authEnabled === true && state.hasUsers === true;
}
```

Two enforcement points consume it:

- **Tunnel start** (`routes/tunnel.ts`) and the boot-time autostart (`index.ts`) call `canExpose()`; on `false` the route answers a `409` problem document with `code: 'auth_required_for_exposure'` (and the autostart is skipped). The client (`features/auth`) matches on `auth_required_for_exposure` to route the operator into owner-account creation, then retries the tunnel.
- **Non-loopback bind** (`index.ts`) calls `checkBindAllowed({ host, exposureAllowed, allowInsecureBind })` before the server starts listening. A non-loopback host with the guard failing **refuses to start** (hard gate, non-zero exit) with an actionable message. `DORKOS_ALLOW_INSECURE_BIND=true` is a narrow, loud-logging escape hatch set only by the container images (the `integration` and `runtime` targets of the root `Dockerfile`), which own the network boundary.

### The `/api` host guard is the login-off complement (DOR-532)

`hostGuard` (`middleware/host-guard.ts`) is one step in the Hono chain (`http/api-chain.ts`), ahead of body parsing and the Better Auth handler (`refuseUntrustedHost`). It 403s (`HOST_NOT_ALLOWED`) any request whose raw `Host` header is not loopback, not in `DORKOS_TRUSTED_HOSTS`, and not the live tunnel host — closing the DNS-rebinding path to `POST /api/sessions/:id/messages`, which CORS structurally cannot see because a rebound request genuinely _is_ same-origin.

**It has two skip conditions, and both matter when you reason about what is actually protected:**

1. **`config.auth.enabled === true`** — the load-bearing choice, not an oversight. Better Auth cookies are scoped to the real origin, so a rebound origin carries no cookie and `sessionGate` already turns it away, while unconditional enforcement would 403 every reverse-proxy self-host on upgrade. Read per request, so turning login on takes effect with no restart.
2. **`DORKOS_ALLOW_INSECURE_BIND`** — skipped unconditionally. **Both `Dockerfile` targets set this**, so the official container image does _not_ run behind this guard; it is one of that flag's five relaxations (listed beside the field in `apps/server/src/env.ts`, which must stay exhaustive). A container owns its own network boundary, and anyone who can reach a published DorkOS port can already run agent turns.

So "the API is behind a `Host` guard" is true only of a login-off, non-container install. Full reasoning, including what this makes load-bearing about cookie scoping: **ADR `260726-232221`**.

Do not confuse it with a locality check. `Host` says which name the caller asked for; only the raw TCP peer address says where the caller is. The runtime-provisioning routes need both and use `isLocalRequest` (`lib/trusted-origins.ts`) — **ADR `260726-232222`**, which also records why trusting a forwarded header for either question is a trap.

### MCP: 4-tier resolution + legacy seeding

`honoMcpAuth(surface)` (`middleware/mcp-auth.ts`, over the framework-free `decideMcpAuth`) guards both `/mcp` and `/a2a`. It keeps the JSON-RPC 401 shape those clients expect and resolves credentials in priority order, allowing on the first match:

1. `env.MCP_API_KEY` — static override for headless deployments (exact match, constant-time, un-revocable from the UI).
2. A per-user Better Auth API key (or session cookie) via `verifyRequestAuth`.
3. Legacy compat: a not-yet-seeded `config.mcp.apiKey`, accepted until seeding retires it.
4. The per-instance local MCP token (`getMcpLocalToken()`), **only where the request policy permits it** (an open request on this computer, or a local agent-computer request) — the replacement for the deleted zero-config pass-through (`specs/mcp-local-auth-posture`). It yields to per-user keys once login is on, per ADR-0320.

**The request policy decides the tokenless path.** `decideMcpAuth` first refuses callers whose `gateAccessFor` answer is `refused`. Its credential acceptors then run in the priority order above.

- **Open request on this computer, `/mcp`:** a closed read-only allowlist can pass tokenless (`isAllowedMcpMessage` in `apps/server/src/services/core/external-mcp/tool-security.ts`). Mutation tools, `resources/read`, unknown methods, a mixed guarded batch and an unparseable body require a credential.
- **Open request on this computer, `/a2a`:** `GET` agent-card discovery can pass without a token; `POST` execution needs one.
- **Credential-required or sealed agent-computer request:** no tokenless access on either surface. Another device cannot use this computer's local token. A sealed agent computer can accept its local token, but not anonymous reads.

The earlier app-wide session gate covers `/mcp`. Where that gate requires a person credential, a session cookie or per-user API key must pass it before the MCP acceptors run; the static override alone cannot satisfy that earlier gate. A2A is authorized by its own MCP-auth path. On the network route, `verifyRequestAuth` ignores session cookies for these tool surfaces and requires a bearer key. See `apps/server/src/middleware/mcp-auth.ts`; do not infer any of these rules solely from `auth.enabled`.

The old global `dork_mcp_*` key is folded into a per-user key by `seedLegacyMcpApiKey(db)`, run on the owner-creation seam and at startup. It inserts the exact key value as an owner-owned Better Auth key (via the plugin's `defaultKeyHasher`) and clears `config.mcp.apiKey` in the same operation — idempotent, so existing MCP clients keep working without a restart. The removed `POST /api/config/mcp/generate-key` and `DELETE /api/config/mcp/api-key` endpoints are replaced by the Better Auth `/api/auth/*` API-key endpoints (client UI in `features/auth`). `GET /api/config` reports the MCP `authSource` as `'env' | 'user-keys' | 'local-token' | 'none'` — `'local-token'` being the normal login-off answer, and `'none'` only the degenerate case where no token could be generated. `authConfigured` is `authSource !== 'none'`, so a default install reports the surface as gated, because it is.

### Cookies, CSRF, and the tunnel hop

Cookies are `httpOnly`, `secure` in production, `sameSite: 'lax'` (the P2 device flow and OAuth callbacks require `lax`). Behind the tunnel or a proxy, `http/better-auth.ts` hands Better Auth the scheme `X-Forwarded-Proto` names, which keeps `secure` cookies correct over the ngrok hop. The CSRF/origin surface is `trustedOrigins`, resolved per request by `resolveTrustedOrigins()` (loopback dev origins + the live tunnel origin) — the same dynamic policy shared with the CORS allowlist. `BETTER_AUTH_SECRET` (or `AUTH_SECRET`) signs sessions; production deployments must set it so sessions survive restarts (`baseURL` is intentionally omitted because the origin is dynamic).

### Client wiring

The client auth slice (`features/auth`) exposes Better Auth only through hooks (`useSignIn`, `useSignUp`, `useSignOut`, `useCurrentUser`); a person's API keys are programs, on `/api/programs` through the Transport (`usePrograms` and its siblings) so no component imports the library directly. `AuthGuard` renders `LoginScreen` when the app-wide auth-required signal is set (a gated request returned `401 AUTH_REQUIRED`); otherwise it is a transparent pass-through (progressive disclosure — no user affordances appear when login is off). It is wired into the client shell (`main.tsx`). `HttpTransport`'s fetch paths send `credentials: 'include'` so the session cookie rides along. See `contributing/architecture.md` for the Transport story.

## Config fields & migrations

| Field                      | Type           | Default | Notes                                                         |
| -------------------------- | -------------- | ------- | ------------------------------------------------------------- |
| `auth.enabled`             | boolean        | `false` | Whether local login is required (progressive-disclosure gate) |
| `cloud.instanceToken`      | string \| null | `null`  | Scoped instance API key from the cloud (**sensitive**), P2    |
| `cloud.instanceName`       | string \| null | `null`  | This instance's name registered with the cloud, P2            |
| `cloud.linkedAccountLabel` | string \| null | `null`  | Human-readable linked-account label, P2                       |
| `cloud.previousLinkProof`  | string \| null | `null`  | Relink proof of the last dropped key (**sensitive**)          |

The old `0.45.0` auth, tunnel-passcode and Cloud config migrations have been retired. Current releases require an upgrade through 0.115 before opening older settings; see [Minimum upgrade version](configuration.md#minimum-upgrade-version). Fresh installs use the schema defaults.

`mcp.apiKey` remains in the schema (and in `SENSITIVE_CONFIG_KEYS`) for the seeding compat window; removing it is deferred to a later config-schema cleanup once seeding has shipped in a release.

## CLI recovery

Machine access equals owner-level trust, so both commands operate directly on the local SQLite DB and `~/.dork/config.json` — no running server, no SMTP:

- `dorkos auth enable` — creates the owner (prompts, or `--email`/`--password`/stdin for non-TTY), then sets `auth.enabled: true`. Errors cleanly if an owner already exists. A running server must be restarted to pick up the change (the CLI writes `config.json` directly; the server's in-process `conf` cache does not watch the file).
- `dorkos auth reset-password` — resets the owner credential (hidden, confirmed). The dispatcher builds a CLI-local `createOwnerAuth(db)` that mirrors the server's Better Auth config so scrypt hashing and table shapes match exactly.

## Anti-Patterns

```typescript
// ❌ NEVER add a second credential-verification path
const session = await auth.api.getSession({ headers }); // duplicates the gate
// ✅ reuse the one shared resolver
const user = await verifyRequestAuth(request);

// ❌ NEVER cache config.auth.enabled at module load
const enabled = configManager.get('auth')?.enabled; // frozen — needs a restart to flip
// ✅ read it per request inside decideSessionGate so enable-login takes effect live

// ❌ NEVER gate a path by its display name or mixed case
if (path === '/API/Sessions') {
  /* bypassed by lowercase routes */
}
// ✅ normalize first: const lowered = path.toLowerCase()

// ❌ NEVER expose an instance on auth.enabled alone
if (configManager.get('auth')?.enabled) startTunnel(); // open API if no gate + no users
// ✅ require BOTH facts
if (canExpose()) startTunnel();

// ❌ NEVER read "is this the operator" off an author kind
if (author.kind === 'human') allowEverything(); // true for every CACHED REMOTE member
// ✅ ask who the owner is
if (isOwnerAuthor(author.id)) allowEverything();

// ❌ NEVER reopen registration on the local install
if (invite) allowSecondSignUp(); // D6: nobody else holds an account on this machine
// ✅ multi-user is the space server (services/spaces), a different role with a roster

// ❌ NEVER mount Better Auth after the chain's body parser
app.all('/api/auth/*', (c) => auth.handler(c.req.raw)); // body already consumed
// ✅ mount it at the chain's `beforeBodyParsing` point (`http/better-auth.ts`),
//    with `requestForBetterAuth(c)`: it keeps the X-Forwarded-Proto origin
```

## Troubleshooting

### `401 { error: 'Unauthorized', code: 'AUTH_REQUIRED' }` on every `/api/*` call

**Cause:** `auth.enabled` is `true` and the request carries no valid session cookie or API key.
**Fix:** Sign in (the client shows `LoginScreen` automatically), or send `Authorization: Bearer <api-key>`. In tests, build the app without calling `initAuth` so `verifyRequestAuth` returns `null` only when intended, or sign in against a temp DB.

### `409` `auth_required_for_exposure` when starting a tunnel

**Cause:** The exposure guard blocked exposure — either `auth.enabled` is `false` or no owner account exists.
**Fix:** Enable login and create an owner (Settings → Login & security, or `dorkos auth enable`), then retry.

### Server refuses to start with a `DORKOS_HOST` bind message

**Cause:** `DORKOS_HOST` is a non-loopback address but login is not configured (hard bind gate).
**Fix:** Run `dorkos auth enable` (then restart), or, only for a container that owns its network boundary, set `DORKOS_ALLOW_INSECURE_BIND=true`.

### "Base URL is not set" advisory at startup

**Cause:** Expected — `baseURL` is intentionally omitted because the server is reachable on both loopback and a dynamic tunnel origin. Harmless (email/password + API keys only; no OAuth redirects).
**Fix:** None. Origin policy lives in `trustedOrigins`.

## Cloud instance (P2): DorkOS accounts

The cloud identity is a **second, fully independent Better Auth instance** in `apps/site` (`apps/site/src/lib/auth.ts`), running on Next.js and Neon Postgres via the Drizzle `pg` adapter. It is the durable **"DorkOS account"** that local instances device-link to. It shares the Better Auth library with the local instance but **never shares a database**, and identities are **never migrated** between the two.

### Handing accounts to the DorkOS Cloud service (DOR-2441)

Accounts are moving from `apps/site` to the DorkOS Cloud service, which serves the same pages and API paths. `DORKOS_CLOUD_ACCOUNTS_ORIGIN` in `apps/site/src/env.ts` controls the hand-over. **Unset (the default, and what every test and credential-free build runs), the site serves everything below itself, exactly as described.** Set to the service's https origin, the site's edge proxy (`apps/site/src/proxy.ts`, decision in `apps/site/src/lib/cloud-accounts/forward.ts`) sends the account surface there:

| Request                                                                                                               | What happens                                                                                                                       | Why                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An account page: `/signin`, `/signup`, `/reset-password/**`, `/verify-email`, `/activate`, `/account/**`, `/admin/**` | 307 to the same path and query                                                                                                     | a session cookie belongs to one host, so the browser has to be where the service sets it                                                                               |
| A browser navigation to `/api/auth/**`, `/api/account/**` or the registry paths (an email link)                       | 307, the same way                                                                                                                  | the same cookie reason                                                                                                                                                 |
| Anything else on those API paths: a bearer token, a body, a background `fetch`                                        | proxied to the same path                                                                                                           | a cross-origin redirect drops `Authorization`, and released CLIs call these paths and must keep working                                                                |
| Managed connections (`/api/instances/connectors/**`, `/api/connectors/managed/**`, `/connectors/managed/**`)          | forwarded by the rules above **only with `DORKOS_CLOUD_MANAGED_CONNECTIONS_FORWARD=1`**; otherwise not forwarded, and switched off | they authenticate against account tables this site no longer holds; the service serves them from its own release, so it goes first and this variable second (DOR-2485) |

The redirect is temporary and sent `no-store`, so unsetting the variable takes effect without a browser remembering the old answer. While the variable is set, managed connections that are not forwarded read as not enabled (`lib/connectors/managed/config.ts`), the two cron routes answer `200 { skipped: 'accounts-service' }` and touch nothing, and the root layout does not mount the session-to-analytics identity bridge, whose session now lives on the service's host. A value that is not an https origin with no path (plain `http` is allowed only for a loopback host), or that names the site's own origin, forwards nothing and logs one line. The loop guard compares exact origins, so never point the variable at another name for this same site (the `www` alias, say): the platform's own redirect between the two would send requests round in a circle.

On Vercel, a changed environment variable reaches traffic only with a new deployment, so turning the hand-over on or off is a redeploy, and promoting the previous deployment reverses it. A proxied request reaches the service from the site's platform, so the service sees that platform's address rather than the caller's. `DORKOS_CLOUD_ACCOUNTS_PROXY_SECRET`, set to the same value on the site and the service, fixes that: on Vercel the site then adds the caller's address (as Vercel reported it) in `x-dorkos-client-address` and the secret in `x-dorkos-proxy-secret`, and the service believes the address only beside the secret. The site always removes a caller's own copy of either header, and never puts them on a redirect. The site sends them only when the platform says it is Vercel (`VERCEL=1` and a `production` or `preview` `VERCEL_ENV`), and treats a value shorter than 32 characters after trimming, or with characters a header cannot carry, as unset. Set the same value, with no surrounding whitespace, on both sides. Scope the variable to Production and mark it sensitive, so `vercel env pull` never writes it into a local file. Unset, proxied requests go out exactly as before, and the service counts every proxied caller together.

### The two-identity model

|                              | Local login (P1)                      | DorkOS account (P2)                        |
| ---------------------------- | ------------------------------------- | ------------------------------------------ |
| Where                        | `apps/server`, SQLite (`packages/db`) | `apps/site`, Neon Postgres                 |
| Purpose                      | Gate one self-hosted instance         | Durable cloud identity instances attach to |
| Email verification           | Never (identifier only, no SMTP)      | Required (Resend)                          |
| Social sign-in               | No                                    | GitHub + Google                            |
| Credential a client holds    | Session cookie                        | —                                          |
| Credential an instance holds | —                                     | Scoped API key (`cloud.instanceToken`)     |

They are **orthogonal**: `auth.enabled` (local) and being linked to a DorkOS account are independent — either can exist without the other, so nothing in the cloud-link path reads `auth.enabled`. A user account never moves from SQLite to Postgres or back; instances _link_ instead.

### Cloud auth instance

`createAuth(adapter)` (`apps/site/src/lib/auth.ts`) is the exported factory (tests build it over `memoryAdapter`; production uses the Neon `pg` adapter). It configures:

- `emailAndPassword` with `requireEmailVerification: true`. Verification and reset email are confined to the mailer seam (`apps/site/src/lib/mailer.ts`, `sendVerificationEmail` / `sendResetPassword`) so tests mock the module, never the network.
- GitHub + Google social providers (`GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET`).
- The **`deviceAuthorization`** plugin (RFC 8628, 8-character user codes, 30-minute expiry) and the **`apiKey`** plugin (`enableMetadata: true`, so each key carries its instance descriptor).
- **`resolveBaseURL()`** picks the public origin Better Auth serves from: production and local use the explicit `BETTER_AUTH_URL`; **preview deploys self-derive it from Vercel's `VERCEL_BRANCH_URL`** (the stable per-branch alias) so every preview authenticates against its own origin without a hardcoded value. Preview also adds the branch + per-deploy URLs to `trustedOrigins` (scoped to our own Vercel hosts, never a blanket `*.vercel.app`). `BETTER_AUTH_URL` is therefore set only in Production; Preview/Development leave it unset.
- `assertProductionAuthEnv()` fails closed at request time (never at `next build`): production requires a 32+ char `BETTER_AUTH_SECRET` and validates the **resolved** origin is non-localhost (a preview's localhost `BETTER_AUTH_URL` is fine because the origin derives from the branch URL), so a misconfigured deploy cannot sign sessions with Better Auth's predictable development fallback.

The Next.js handler mounts at `apps/site/src/app/api/auth/[...all]/route.ts` via `toNextJsHandler(auth)`.

### Cloud account identity key

Better Auth 1.7 identifies a provider account by `(issuer, accountId)`. The
hosted `account` table therefore requires `issuer` and enforces that pair with
the `account_issuer_accountId_unique` index. The issuer comes from the
authentication method, not from a blanket `providerId` prefix:

| Existing `providerId` | Backfilled issuer             |
| --------------------- | ----------------------------- |
| `credential`          | `local:credential`            |
| `github`              | `local:oauth:github`          |
| `google`              | `https://accounts.google.com` |

`apps/site/drizzle/0010_tearful_captain_cross.sql` validates every legacy row
before adding the column. An unknown provider, a null provider, or two rows
that would become the same `(issuer, accountId)` aborts the migration without
changing the old table. Do not reuse the local SQLite migration's
`local:<providerId>` backfill here: the local server has no social-provider
rows, while the hosted database does.

### Device-link sequence

A local instance links via `cloud-link.ts` + `CloudLinkManager` (or `dorkos cloud login` / the Settings panel). The cloud base URL is `resolveCloudBaseUrl()` (`env.DORKOS_CLOUD_URL`, default `https://dorkos.ai`; override for local dev against the site):

1. **Request a code** — the instance calls `POST /api/auth/device/code` with its descriptor JSON in `scope` (its `name` is the one the person chose; with none, the name it was last linked under when `cloud.instanceNameChosen` is set or it is a plain default, and it does not read as the host name; else a default like `Mac 4F2`, the same one `GET /api/cloud/account-link` suggests; never `os.hostname()`, DOR-4991; plus `previousLinkProof` when it held a key before: `base64url_nopad(HMAC-SHA256(key = that key, message = "dorkos-relink-v1"))`, so the cloud can continue that link when the same DorkOS account approves and the earlier link is still live; the cloud keeps only a one-way hash of the proof and retires the old key at the token exchange); the cloud returns `{ device_code, user_code, verification_uri, interval, expires_in }`. The instance shows the 8-character `user_code` and opens `verification_uri` (`dorkos.ai/activate`).
2. **Approve** — the user signs in (or up) at `/activate` and approves. `/activate` requires a session (redirects to `/signin?returnTo=…`) and shows the requesting instance before Approve/Deny.
3. **Poll → key swap** — the instance polls `POST /api/auth/device/token`, honoring `interval` / `slow_down` (RFC 8628). By default that route mints a **browser session** on approval; an instance must instead hold a revocable, account-scoped API key. The `after` hook on `/device/token` (`apps/site/src/lib/auth.ts`) does the swap: it mints an instance API key (`createInstanceApiKey`, metadata = the instance descriptor), **deletes the just-created session**, strips `set-cookie`, and rewrites the body to `{ access_token: <key>, token_type: 'Bearer', scope: 'instance' }`. Denial → `access_denied`; expiry → `expired_token`.
4. **Store + heartbeat** — the instance stores the key at `config.cloud.instanceToken` (sensitive-field pattern, same handling as `tunnel.authtoken`) and calls `POST /api/instances/heartbeat` on startup and every 15 minutes with `{ platform, dorkosVersion }` (no name: the account keeps the one sent at link time). The heartbeat creates/refreshes the instance's `instance` row (`lastSeenAt`) and returns the owning account label, persisted to `config.cloud.linkedAccountLabel`.

### The `instance` registry table

`apps/site/src/db/instance-schema.ts` — one row per linked instance: `id` (uuid pk, **equals** the `instanceId` in the owning API key's `metadata`, so a heartbeat carrying only the key can find its row), `userId` (intra-cluster FK → `user`, `onDelete: cascade`), `name`, `platform`, `dorkosVersion`, `createdAt`, `lastSeenAt`, `revokedAt` (null while live). Rendered at `/account/instances`.

Hard-isolated from `marketplaceInstallEvents`: no foreign key, join column, or shared identifier crosses the account ↔ telemetry boundary. Enforced by `apps/site/src/db/__tests__/schema.test.ts` (telemetry has zero foreign keys; no account table references telemetry; account-cluster foreign keys stay within `user/session/account/verification/apikey/deviceCode/instance`).

### Revocation semantics (→ 401)

Revoke from `/account/instances` (or `POST /api/instances/revoke`, ownership-enforced). `revokeInstance` (`apps/site/src/lib/instance-service.ts`) **deletes the owning API key** so it immediately stops verifying, and stamps `instance.revokedAt`. The instance detects the `401` on its next heartbeat, and `CloudLinkManager` clears `config.cloud.instanceToken`, sets the `unlinked` state with reason `"This instance was unlinked"`, and stops the heartbeat timer — no retry-loop on a dead key. `dorkos cloud logout` / `DELETE /api/cloud/account-link` is best-effort local: it clears the local token but cannot self-revoke (cloud revoke is session-guarded; a human revokes from `/account/instances`).

### Local wiring

- **Config:** the `cloud` section (`packages/shared/src/config-schema.ts`) — `instanceToken` (sensitive), `instanceName`, `linkedAccountLabel`; fresh-install defaults come from the schema.
- **Local routes:** `apps/server/src/routes/cloud.ts` — `POST /api/cloud/link-flows`, `GET /api/cloud/account-link` (`idle | pending | linked | expired | denied | unlinked`), `DELETE /api/cloud/account-link`, `GET /api/cloud/status`.
- **CLI:** `dorkos cloud login | logout | status` (`packages/cli/src/commands/cloud-dispatcher.ts`) — the device flow talks directly to the cloud, so it works headless.
- **Client:** the Settings → "DorkOS account" panel (`apps/client/src/layers/features/cloud-link/`) drives the four `Transport` cloud methods (`cloud-methods.ts`); it is visible regardless of local login.

See `specs/accounts-and-auth/02-specification.md` for the full design and `contributing/configuration.md` for the config + env-var reference.

## Cloud account management (DOR-187)

Layered on the cloud instance: an admin surface, self-serve account lifecycle,
and an audit trail. Cloud-only — the local single-owner server has none of this.
Full design in `specs/cloud-account-management/02-specification.md`.

### Admin plugin

The Better Auth [`admin`](https://better-auth.com/docs/plugins/admin) plugin
(`admin()` in `lib/auth.ts`, `adminClient()` in `lib/auth-client.ts`) provides
ban/unban, impersonate, revoke sessions, set role/password, list/search, and hard
remove — all through Better Auth's typed API (`auth.api.*` / `authClient.admin.*`),
never raw SQL. A single **`admin`** role grants every operation (no custom access
controller); `defaultRole` stays `user`, so self-registrations are never admin.

**Break-glass promote.** No admin exists to promote the first admin, so two
mechanisms bootstrap it:

- `ADMIN_USER_IDS` (env, comma-separated user ids) grants full admin regardless of
  `role` — the zero-state seed; set the founder's `user.id` on first deploy.
- A durable one-time promotion is a break-glass `UPDATE "user" SET role='admin'
WHERE id='…'` via the **Neon SQL editor** (the only sanctioned raw-SQL touch).

**Ban vs delete.** Prefer **ban** (reversible; revokes sessions) for moderation;
reserve hard `removeUser` / self-serve delete for genuine erasure. Better Auth's
`banUser` revokes _sessions_ but not _API keys_, so `lib/admin-audit-hook.ts` also
**disables the banned account's API keys** (`enabled: false`) — otherwise a banned
user's linked instances would keep authenticating heartbeats.

### Self-serve delete + export (GDPR/CCPA)

At `/account` (the `DangerZone` in `features/account`):

- **Delete my account** → `authClient.deleteUser()`. Because `user.deleteUser`
  configures `sendDeleteAccountVerification`, deletion requires an emailed token
  (a hijacked session cannot silently erase). On confirmation the `onDelete:
cascade` chain (`session`/`account`/`apikey`/`instance` → `user`) erases
  everything; a linked instance 401s on its next heartbeat and self-unlinks.
- **Export my data** → `GET /api/account/export` (`lib/account-service.ts`)
  assembles the caller's own rows into a portability JSON. **Secrets are never
  exported** — password hashes, OAuth tokens, and API-key values are stripped.

### accountLinking (D-A)

`account.accountLinking` is enabled with `trustedProviders: ['google', 'github',
'email-password']` and `allowDifferentEmails: false`, so a social sign-in with the
same **verified** email links to the existing account rather than creating a
duplicate ("my instances vanished"). Verified-email-only linking closes the
classic auto-link account-takeover vector.

### Audit log

`audit_log` (`db/audit-schema.ts`, written via `lib/audit-service.ts`) is an
append-only record of every admin action and self-serve deletion (actor, action,
target, reason, metadata, time). It has **no foreign key to `user`** — the trail
must outlive a GDPR-erased account, so it is deliberately outside the cascade
cluster and stays hard-isolated from install telemetry. Impersonation is audited
explicitly and also stamped on `session.impersonatedBy`.

### Cleanup jobs (DOR-194)

`GET /api/cron/instance-expiry` runs `runCleanup` (`lib/cleanup-service.ts`)
over the account tables through the Better Auth adapter. A Vercel Cron entry in
`apps/site/vercel.json` used to hit it hourly; that entry is gone now that
`DORKOS_CLOUD_ACCOUNTS_ORIGIN` is permanently set in production, so this route
already answered `200 { skipped: 'accounts-service' }` and touched nothing (see
above) — DorkOS Cloud's own scheduler runs the equivalent sweep on its side. The
route and its `CRON_SECRET` gate are otherwise unchanged; deleting the route
itself is a separate, later change (DOR-2442). It is one of the two routes the
old combined `/api/cron/cleanup` split into; the other,
`/api/cron/event-retention`, sweeps managed-connector event rows and, for the
same reason, is currently also a no-op in production. Its cron entry stays in
`apps/site/vercel.json` for now regardless: it belongs to managed connections,
which move separately, and that migration owns its retirement. The two share
nothing but the `CRON_SECRET` check in `lib/cron/auth.ts`. One idempotent pass:

- **Purges never-verified accounts** — `user` rows still `emailVerified = false`
  after 7 days (`UNVERIFIED_USER_TTL_MS`). The `user` delete cascades its
  sessions/OAuth links/API keys/instances via the schema FKs. Expired one-time
  `verification` tokens are swept alongside (they key by `identifier`, never
  `userId`, so they can't be correlated to an account — deleting the expired ones
  is the honest sweep, mirroring Better Auth's own lazy cleanup).
- **Deletes expired device codes** — `deviceCode` rows past `expiresAt`.
- **Auto-revokes stale instances** — `instance` rows silent for 30 days
  (`STALE_INSTANCE_TTL_MS`) are **revoked, not deleted**: the same
  `revokeInstance` path a human uses (delete the owning API key, stamp
  `revokedAt`), so the row survives at `/account/instances` as "revoked" history
  instead of silently vanishing. Fresh/live instances are never touched.

It returns per-category counts (`{ unverifiedUsers, expiredDeviceCodes,
staleInstances }`) and writes one best-effort `system.cleanup` audit row when a
run removes anything.

**The `CRON_SECRET` gate.** The route requires `Authorization: Bearer
<CRON_SECRET>` (Vercel Cron sends this when the env var is set). `CRON_SECRET` is
optional in `env.ts`, but the route **fails closed**: unset (or a mismatch) → 401,
so it can never be triggered unauthenticated. Set a strong random value in the
deployment.

**Before any manual bulk run, branch Neon first.** `runCleanup` is destructive
(it deletes accounts). Validate on a Neon branch — or invoke `runCleanup(auth, {
dryRun: true })`, which reports the counts it _would_ remove without mutating
anything — before running it against production data by hand.

### Key files (cloud account management)

| Concept                                      | Location                                                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| Admin plugin + delete/link config            | `apps/site/src/lib/auth.ts`                                                      |
| Admin-action audit + ban hook                | `apps/site/src/lib/admin-audit-hook.ts`                                          |
| Audit log service                            | `apps/site/src/lib/audit-service.ts`                                             |
| Scheduled cleanup service                    | `apps/site/src/lib/cleanup-service.ts`                                           |
| Cleanup cron route (unscheduled — see above) | `apps/site/src/app/api/cron/instance-expiry/route.ts`                            |
| Audit table + registry plugin                | `apps/site/src/db/audit-schema.ts`, `apps/site/src/lib/audit-registry-plugin.ts` |
| Data export service                          | `apps/site/src/lib/account-service.ts`                                           |
| Export route                                 | `apps/site/src/app/api/account/export/route.ts`                                  |
| Client admin + delete wrapper                | `apps/site/src/lib/auth-client.ts`                                               |
| `/account` Danger Zone UI                    | `apps/site/src/layers/features/account/ui/DangerZone.tsx`                        |
| Admin columns + `impersonatedBy`             | `apps/site/src/db/auth-schema.ts`                                                |

### Runbook: destructive ops

Before any bulk destructive operation (mass ban, bulk delete) or a schema change
touching the auth tables, **create a Neon branch** and validate there first. The
admin columns migration (`drizzle/0004_*`) is additive (nullable columns +
`role` defaulted), so it backfills existing rows safely.
