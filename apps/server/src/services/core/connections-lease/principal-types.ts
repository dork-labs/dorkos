/**
 * The shapes of a process-authenticated principal carried from a verified
 * server boundary into connector authorization.
 *
 * Only the types, and the runtime id list one of them is drawn from, live
 * here, with the resolved agent identity a principal answers to: plain data
 * both sides read, resolved only by `core/agent-identity`. Minting a principal
 * and checking that one is authentic stay with the space side
 * (`services/connectors/principal/server-principal.ts`).
 *
 * @module services/core/connections-lease/principal-types
 */

/** Installation or signed-in account that owns connector authority. */
export type ConnectorOwnerAuthority =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'local_install'; readonly installationId: string };

/**
 * Every runtime id the server can register outside tests, and so every runtime
 * adapter that may receive a turn-bound connector principal.
 *
 * @internal Exported for testing.
 */
export const CONNECTOR_RUNTIMES = [
  'claude-code',
  'codex',
  'opencode',
  'doe',
  'computer-local',
] as const;

/** One of {@link CONNECTOR_RUNTIMES}. */
export type ConnectorRuntime = (typeof CONNECTOR_RUNTIMES)[number];

/** Verified identity and execution context for one server-side caller. */
export type ServerPrincipalClaims =
  | { readonly kind: 'operator'; readonly owner: ConnectorOwnerAuthority }
  | {
      readonly kind: 'program';
      readonly owner: ConnectorOwnerAuthority;
      readonly credentialId: string;
    }
  | {
      readonly kind: 'agent';
      readonly owner: ConnectorOwnerAuthority;
      readonly agentId: string;
      readonly agentPath: string;
    }
  | {
      readonly kind: 'runtime';
      readonly owner: ConnectorOwnerAuthority;
      readonly bindingId: string;
      readonly runtime: ConnectorRuntime;
      readonly canonicalSessionId: string;
      readonly agentId: string;
      readonly agentPath: string;
      readonly canonicalCwd?: string;
    }
  | {
      readonly kind: 'bridged';
      readonly owner: ConnectorOwnerAuthority;
      readonly platform: string;
      readonly platformUserId: string;
    };

/** Authenticated process-local proof of server-derived principal claims. */
export interface ServerPrincipalProof {
  /** Claims resolved by the verified caller boundary. */
  readonly claims: ServerPrincipalClaims;
}

/**
 * A resolved agent identity — who is acting, and the highest tier they may
 * reach. Carries no token material.
 */
export interface AgentIdentity {
  /** Absolute path to the agent's project directory — the stable agent identity. */
  agentPath: string;
  /** Human-readable agent name, for Activity attribution labels. */
  displayName: string;
  /** When the presented token was minted. ISO 8601 UTC. */
  createdAt: string;
  /**
   * Why this identity names a known agent that is no longer acting as itself,
   * or absent when it is live (DOR-486 review).
   *
   * Resolution used to answer `undefined` for a revoked or expired token, which
   * made a shut-off agent indistinguishable from a caller that never identified
   * itself — and an unidentified caller is decided on the install's DEFAULTS, so
   * turning an agent off would have handed it whatever everyone else may do.
   * Naming the state is what lets every consumer fail closed on it:
   *
   * | Consumer                  | What an inactive identity gets                    |
   * | ------------------------- | ------------------------------------------------- |
   * | `resolveCallPermission`   | every action with an area is Blocked, both states |
   * | `enforceCapabilityTier`   | `revoked` → refused every non-read action; `expired` → the tier alone |
   * | `routes/room-caller.ts`   | `AGENT_IDENTITY_UNVERIFIED`, both states          |
   * | Activity attribution      | named as itself — knowing WHO tried is the point  |
   *
   * `expired` is not refused the no-area actions a revoked one is, and the
   * asymmetry is deliberate: revocation is a person saying stop, while expiry is
   * a clock, and hard-blocking on a clock would stop a long-running agent that
   * had done nothing wrong. Either way the caller never reaches more than it
   * would by going anonymous — dropping or ageing a credential must never widen
   * anything.
   */
  inactive?: 'revoked' | 'expired';
  /**
   * The chat a live process holding the presented token runs (DOR-5264),
   * from this server's memory (`token-chats.ts`). Set only by `AgentIdentityService.resolve` (`core/agent-identity`),
   * only for a live token, and only while its entry lasts. Absent means the
   * token names no chat; it never names another one.
   */
  chatId?: string;
}

/**
 * Who is calling, as the loopback listener proved it: the bearer's principal,
 * bound to one turn binding, and the agent identity resolved from it. Built by
 * the server from the connection, never from anything the caller sent
 * (security K1), so the run rule checks the call's context against it.
 */
export interface LoopbackCaller {
  /** How the call reached the port. */
  readonly transport: 'loopback';
  /** The turn-bound principal; its claims are always a runtime's. */
  readonly principal: ServerPrincipalProof;
  /** The active agent identity resolved from the principal's path. */
  readonly identity: AgentIdentity;
  /**
   * Tools this caller is not shown: blocked by permission (spec
   * `agent-permissions` D15) or not yet shown to its runtime (C12). A call to
   * one by name reads exactly like a missing tool (security M3).
   */
  readonly hiddenToolNames: ReadonlySet<string>;
  /**
   * The part of {@link hiddenToolNames} the caller's runtime is not shown yet (the C12 groups,
   * and compaction on a runtime that cannot compact), without the tools a person Blocked. A
   * tool that reaches another by name refuses these; a Blocked tool goes through its gate.
   */
  readonly runtimeHiddenToolNames: ReadonlySet<string>;
}
