---
number: 320
title: Optional-by-default local login, auto-required on exposure; subsumes tunnel passcode and global MCP key
status: accepted
created: 2026-07-02
spec: accounts-and-auth
superseded-by: null
supersedes: 0103
---

# 0320. Optional-by-default local login, auto-required on exposure; subsumes tunnel passcode and global MCP key

## Status

Accepted

Amended by [261006-235239](261006-235239-people-and-agents-hold-equal-accounts.md) (equal accounts; 2026-10-06 vision reset): retires "registration auto-closes after the first user" and the single-person trust domain behind it. People and agents get equal accounts with Owner, Admin, Member and Guest access levels. Optional local login, login required on exposure, and per-account API keys stand.

Amended by [261015-125850](261015-125850-this-computer-and-other-devices.md) (this computer and other devices; 2026-10-15): retires the single global "Require login" switch as what decides whether a request needs a person session. Requests are classified (this computer, other device, relayed, hub); this computer is trusted by default with a visible "Ask for a password on this computer too", and other devices always need a person session bound to the route that made it. No required account, an owner credential for exposure, and per-account API keys stand.

Amended by [261231-025237](261231-025237-the-account-says-who-the-mac-says-yes-once.md) (the account says who, the Mac says yes once; accepted 2026-12-30; planned, not built, so the rule here governs until it ships): widens "enabling exposure (tunnel or non-loopback bind) hard-requires creating the owner account first". A Touch ID passkey that the server checks will count as the owner's proof, and the owner password becomes optional. No required account, proof of the owner for exposure, and per-account API keys stand.

## Context

Zero-config local startup is a core DorkOS value, but the current protection for exposed instances is a 6-digit tunnel passcode (strictly weaker than real credentials) plus a single global MCP Bearer key, and n8n-style mandatory first-run logins add a signup wall a local single-user dev tool does not need. Verified industry norm (n8n, Metabase, Grafana, PostHog): login and multi-user stay free; the open-core gates are features (SSO/SCIM/RBAC), not headcount. A DorkOS-specific constraint: anyone who can drive agents effectively holds the server process's filesystem access and spends the owner's Claude quota, so multi-user access is a trust-domain decision, not a UI toggle.

## Decision

Local login is optional and off by default; enabling exposure (tunnel or non-loopback bind) hard-requires creating the owner account first. Better Auth subsumes the tunnel passcode and cookie-session middleware (passcode config deprecated via migration), and per-user scoped API keys (Better Auth `apiKey` plugin) replace the global `dork_mcp_*` key (env `MCP_API_KEY` retained for headless use). The schema is multi-user-capable from day one, but registration auto-closes after the first user; invites wait for a viewer/operator role model in a fast-follow spec. No first-run account prompt until there are nameable benefits; prompts are contextual at the moment of value.

## Consequences

### Positive

- Zero-config local UX preserved; exposed instances get real credentials instead of a 6-digit PIN; one auth path instead of three (passcode, cookie-session, global key).
- Honest posture: no login wall without a benefit to name; no invite button implying isolation that does not exist.

### Negative

- Breaking change for existing passcode users (credentials must be re-established; migration + changelog required).
- Two operating modes (auth on/off) double the middleware test matrix.
- OSS multi-user invites are deferred, which slightly lags the n8n Community feature set until the fast-follow ships.
