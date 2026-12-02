import { InstallationFileWrites } from './writes/installation-file-writes.js';
/** Production HTTP composition over the existing canvas, room, owner and approval services. */
import fs from 'node:fs';
import path from 'node:path';
import {
  agents,
  agentIdentityTokens,
  authors,
  sessionMetadata,
  and,
  eq,
  isNull,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import type { RequestFacts } from '../../../http/request-facts.js';
import { isContained } from '../../../lib/boundary.js';
import {
  TOKEN_ABSOLUTE_TTL_MS,
  TOKEN_IDLE_TTL_MS,
} from '../../core/agent-identity/agent-identity-service.js';
import type { ApprovalService } from '../../core/approvals/approval-service.js';
import {
  createServerPrincipal,
  isServerPrincipal,
} from '../../connectors/principal/server-principal.js';
import type {
  ServerPrincipalClaims,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import { queueKeyOf } from '../../session/resolution/session-key-registry.js';
import type { CallerIdentity, identifyCaller } from '../../core/capabilities/context/caller.js';
import { agentCredentialDigest } from '../../core/capabilities/capability-definition.js';
import type { RoomService } from '../../rooms/room-service.js';
import type { AuthorRecord } from '../../rooms/author-registry.js';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { authorRoomViewer, type RoomAuthorFacts } from '../../core/member-checks/member-gate.js';
import type { RoomStore } from '../../rooms/room-store.js';
import type { RoomRepoStore } from '../../rooms/repo/room-repo-store.js';
import type { CanvasDocumentStore } from '../canvas-document-store.js';
import { parseScope } from '../scopes.js';
import { DocChannelDownstream } from './downstream/service.js';
import { createDocDownstreamAuthority } from './downstream/authority.js';
import {
  DocChannelAuthorization,
  DocChannelNotFoundError,
  type DocChannelActor,
} from './authorization.js';
import { DocChannelStore } from './store.js';
import { DocChannelService } from './service.js';
import { DocChannelGrants } from './grants.js';
import { DocChannelIngest } from './ingest.js';
import { DocRouteControls } from './route-controls/controls.js';
import { DocRouteGrantError, type DocGrantAuthority } from './grant-policy.js';
import {
  docInstallationOwner,
  isInstallationAuthority,
  sameDocOwnerAuthority,
  readDocSourceDescriptor,
} from './doc-source-policy.js';
export {
  docInstallationOwner,
  sameDocOwnerAuthority,
  readDocSourceDescriptor,
} from './doc-source-policy.js';
export type { DocSourceDescriptor, DocSourceDependencies } from './doc-source-policy.js';

/**
 * A request's caller as the HTTP chain resolved it: its raw headers, agent and
 * account, and the transport facts the person rule reads (its peer, ingress
 * and method).
 */
export type DocChannelCaller = RequestFacts;

/** What a caller is about to do to a document: look at it, or change it. */
export type DocChannelAccess = 'read' | 'write';

/**
 * Who the caller is in a room, as a room author. It throws for a caller that
 * cannot be one at this access: an agent whose token does not verify, a key
 * that writes, or a write with no person session once an owner exists. The
 * composition root passes the room routes' own answer (`resolveCaller`).
 */
export type ResolveRoomCaller = (
  caller: DocChannelCaller,
  access: DocChannelAccess
) => { readonly id: string };

/** What the composition hands the document channel's HTTP routes and startup. */
export interface DocChannelHttpComposition {
  fileWrites: InstallationFileWrites;
  service: DocChannelService;
  grants: DocChannelGrants;
  downstream: DocChannelDownstream;
  channels: DocChannelStore;
  authorization: DocChannelAuthorization;
  grantAuthority: DocGrantAuthority;
  routeControls: DocRouteControls;
  /**
   * Who a request is to the document channel, at the access it asks for; page
   * envelopes carry no authority. Every canvas document route, the file-save
   * recovery routes and the document streams ask this one function.
   */
  actor(caller: DocChannelCaller, access: DocChannelAccess): DocChannelActor;
  /**
   * Who a caller the server already named is to the document channel: the one
   * mapping both doors use. {@link actor} hands it the caller the server's
   * caller order names for a hand route; the capability mount hands it
   * `context.caller` and `context.callerBinding` (ADR 261125-114705,
   * amendment 16). The person, or a program key of the owner's account, is the
   * owner; an agent is its own agent, bound to `binding`, and refused without
   * one. A peer key, an approval token and nobody are never the owner.
   *
   * @param caller - Who is calling, as the server named them; `undefined` for nobody.
   * @param binding - A verified agent's binding; compared only, never decides who calls.
   */
  actorOf(caller: CallerIdentity | undefined, binding: string | undefined): DocChannelActor;
}

/** Use real server-owned instances; no independent physical document writer or transcript store. */
export function createDocChannelHttpComposition(deps: {
  db: Db;
  documents: CanvasDocumentStore;
  rooms: RoomService;
  /**
   * What a room viewer maker takes for the claim-built author: the rooms' own `roomAuthorFacts`
   * (an author's facts) and `roomWorkSpace` (the space this server's work acts in).
   */
  roomViewerFacts: {
    authorFacts: (author: Pick<AuthorRecord, 'id' | 'kind' | 'naturalKey'>) => RoomAuthorFacts;
    workSpace: () => SpaceInCall;
  };
  roomStore: RoomStore;
  roomRepos: RoomRepoStore;
  approvals: ApprovalService;
  installationId: string;
  runtimePrincipalCurrent?: (proof: ServerPrincipalProof) => boolean;
  revalidateRuntime?: (proof: ServerPrincipalProof) => Promise<boolean>;
  /** Refuses a caller that cannot be anyone in a room, before a principal is minted. */
  resolveRoomCaller: ResolveRoomCaller;
  /** The server's one caller order, which `context.caller` is built by; boot hands it in. */
  identifyCaller: typeof identifyCaller;
  /** The server's person rule, the one `context.caller` is built with; boot hands it in. */
  isPerson: (facts: RequestFacts) => boolean;
}): DocChannelHttpComposition {
  const channels = new DocChannelStore(deps.db);
  const tokens = new WeakMap<ServerPrincipalProof, string>();
  const currentOwner = () => docInstallationOwner(deps.installationId);
  const sameOwnerAuthority = (recorded: unknown) => sameDocOwnerAuthority(recorded, currentOwner());
  // An agent's turn proof is minted by the connector runtime, which names this
  // installation as its owner whether or not an owner account exists, so it can
  // never name the account. Every other proof must match the current owner
  // exactly: authority from before an account existed does not carry over.
  const sameOwner = (claims: Pick<ServerPrincipalClaims, 'kind' | 'owner'> | undefined) =>
    !!claims &&
    (sameOwnerAuthority(claims.owner) ||
      (claims.kind === 'runtime' && isInstallationAuthority(claims.owner, deps.installationId)));
  const principalCurrent = (proof: ServerPrincipalProof): boolean => {
    if (!isServerPrincipal(proof) || !sameOwner(proof.claims)) return false;
    const claims = proof.claims;
    if (claims.kind === 'operator') return true;
    if (claims.kind === 'runtime') return deps.runtimePrincipalCurrent?.(proof) === true;
    if (claims.kind !== 'agent') return false; // Runtime turn proofs use their own composition in the dispatch layer.
    const digest = tokens.get(proof);
    const token = digest
      ? deps.db
          .select()
          .from(agentIdentityTokens)
          .where(eq(agentIdentityTokens.tokenHash, digest))
          .get()
      : undefined;
    const agent = deps.db.select().from(agents).where(eq(agents.id, claims.agentId)).get();
    const now = Date.now();
    const created = Date.parse(token?.createdAt ?? '');
    const used = Date.parse(token?.lastUsedAt ?? token?.createdAt ?? '');
    return (
      !!token &&
      !token.revokedAt &&
      token.agentPath === claims.agentPath &&
      Number.isFinite(created) &&
      now - created <= TOKEN_ABSOLUTE_TTL_MS &&
      now - (Number.isFinite(used) ? used : created) <= TOKEN_IDLE_TTL_MS &&
      agent?.status === 'active' &&
      agent.projectPath === claims.agentPath
    );
  };
  const membership = (roomId: string, claims: ServerPrincipalClaims) => {
    const key =
      claims.kind === 'agent' || claims.kind === 'runtime'
        ? claims.agentPath
        : claims.kind === 'operator'
          ? claims.owner.kind === 'user'
            ? `user:${claims.owner.userId}`
            : 'local'
          : null;
    if (!key) return undefined;
    const kind = claims.kind === 'operator' ? 'human' : 'agent';
    const author = deps.db
      .select()
      .from(authors)
      .where(and(eq(authors.kind, kind), eq(authors.naturalKey, key), isNull(authors.retiredAt)))
      .get();
    if (!author) return undefined;
    if (
      (claims.kind === 'agent' || claims.kind === 'runtime') &&
      author.mintedForManifestId !== claims.agentId
    )
      return undefined;
    const { authorFacts, workSpace } = deps.roomViewerFacts;
    const viewer = authorRoomViewer(authorFacts({ ...author, kind }), workSpace());
    try {
      return deps.rooms.requireMembership(roomId, viewer);
    } catch {
      return undefined;
    }
  };
  const authorization = new DocChannelAuthorization(deps.db, deps.documents, {
    ownsInstallation: sameOwner,
    principalCurrent,
    roomMembership: membership,
    revalidateRuntime: (proof) => deps.revalidateRuntime?.(proof) ?? Promise.resolve(false),
  });
  const resolveTarget: DocGrantAuthority['resolveTarget'] = (input, tx) => {
    const scope = deps.documents.lifecycle.resolveScope(input.scope);
    const parsed = parseScope(scope);
    if (input.route.to === 'log')
      return { agentId: null, agentPath: null, sessionId: null, runtime: null, scope };
    const agentId =
      input.route.to === 'agent:owner' || input.route.to === 'room:self'
        ? input.openerAgentId
        : input.route.to.slice(6);
    const executor = tx ?? deps.db;
    const agent = agentId
      ? executor.select().from(agents).where(eq(agents.id, agentId)).get()
      : undefined;
    if (!agent || agent.status !== 'active') throw new DocRouteGrantError('TARGET_UNAVAILABLE');
    let sessionId: string | null = parsed.kind === 'session' ? parsed.id : null;
    if (parsed.kind === 'session' && input.route.to !== 'agent:owner') {
      const candidates = executor
        .select()
        .from(sessionMetadata)
        .where(
          and(
            eq(sessionMetadata.agentPath, agent.projectPath),
            eq(sessionMetadata.runtime, agent.runtime)
          )
        )
        .all();
      const canonical = new Set(
        candidates.map((candidate) =>
          deps.documents.lifecycle
            .resolveScope(`session:${queueKeyOf(candidate.sessionId)}`)
            .slice(8)
        )
      );
      if (canonical.size !== 1) throw new DocRouteGrantError('TARGET_UNAVAILABLE');
      sessionId = [...canonical][0]!;
    }
    if (parsed.kind === 'room') {
      const author = executor
        .select()
        .from(authors)
        .where(
          and(
            eq(authors.kind, 'agent'),
            eq(authors.naturalKey, agent.projectPath),
            isNull(authors.retiredAt)
          )
        )
        .get();
      if (
        !author ||
        !membership(parsed.id, {
          kind: 'agent',
          owner: currentOwner(),
          agentId: agent.id,
          agentPath: agent.projectPath,
        })
      )
        throw new DocRouteGrantError('TARGET_UNAVAILABLE');
      sessionId = deps.roomStore.getRoomSession(parsed.id, author.id);
    }
    if (!sessionId) throw new DocRouteGrantError('TARGET_UNAVAILABLE');
    sessionId = deps.documents.lifecycle.resolveScope(`session:${queueKeyOf(sessionId)}`).slice(8);
    const session = executor
      .select()
      .from(sessionMetadata)
      .where(eq(sessionMetadata.sessionId, sessionId))
      .get();
    if (
      !session?.runtime ||
      session.agentPath !== agent.projectPath ||
      session.runtime !== agent.runtime
    )
      throw new DocRouteGrantError('TARGET_UNAVAILABLE');
    return {
      agentId: agent.id,
      agentPath: agent.projectPath,
      sessionId,
      runtime: session.runtime,
      scope,
    };
  };
  const resolveSourceRoot = (documentId: string, tx?: DbTransaction): string | null => {
    const source = readDocSourceDescriptor(deps, documentId, tx);
    if (!source.sourcePath) return null;
    const canonicalRoot = fs.realpathSync(source.rootCandidate!);
    if (source.matchRoot && fs.realpathSync(source.matchRoot) !== canonicalRoot)
      throw new DocRouteGrantError('LOCAL_SOURCE_UNAVAILABLE');
    if (source.allowedRoot && !isContained(canonicalRoot, fs.realpathSync(source.allowedRoot)))
      throw new DocRouteGrantError('LOCAL_SOURCE_UNAVAILABLE');
    const file = fs.realpathSync(path.resolve(canonicalRoot, source.sourcePath));
    if (!isContained(file, canonicalRoot)) throw new DocRouteGrantError('LOCAL_SOURCE_UNAVAILABLE');
    return canonicalRoot;
  };
  const sourceRoot = (documentId: string, tx?: DbTransaction): string | null => {
    try {
      return resolveSourceRoot(documentId, tx);
    } catch (error) {
      if (error instanceof DocRouteGrantError || error instanceof DocChannelNotFoundError)
        throw error;
      throw new DocRouteGrantError('LOCAL_SOURCE_UNAVAILABLE');
    }
  };
  const grantAuthority: DocGrantAuthority = {
    resolveScope: (scope) => deps.documents.lifecycle.resolveScope(scope),
    requireCurrent: (documentId, actor, write, tx) =>
      authorization.requireCurrent(documentId, actor, write, tx),
    resolveTarget,
    sourceRoot,
    originCurrent: (documentId, opener, tx) => {
      const channel = channels.getChannel(documentId, tx);
      const agent = (tx ?? deps.db).select().from(agents).where(eq(agents.id, opener)).get();
      return channel?.openerAgentId === opener && agent?.status === 'active';
    },
    requireGrantedCurrent: (grant, tx) => {
      // Persisted grant evidence is verified by DocChannelGrants. Recheck the owning physical scope here,
      // without minting an operator principal or borrowing an expired opener-turn proof.
      const origin = (
        grant.approvalEvidence as {
          binding?: { origin?: Pick<ServerPrincipalClaims, 'kind' | 'owner'> };
        }
      ).binding?.origin;
      // A grant an agent made for itself records its runtime proof, which names
      // this installation, so it stays current after an owner account is
      // created, as does that agent's live access. "Authority from before the
      // account does not carry over" applies to operator grants only.
      if (!sameOwner(origin)) throw new DocChannelNotFoundError();
      const identity = deps.documents.lookupIdentity(grant.documentId);
      const channel = channels.getChannel(grant.documentId, tx);
      if (!identity || !channel || channel.closedAt !== null || grant.revokedAt)
        throw new DocChannelNotFoundError();
      deps.documents.lifecycle.assertReady(grant.documentId);
      const scope = deps.documents.lifecycle.resolveScope(identity.scope);
      if (
        channel.scope !== scope ||
        deps.documents.lifecycle.resolveScope(
          String((grant.approvalEvidence as { binding?: { scope?: string } }).binding?.scope ?? '')
        ) !== scope
      )
        throw new DocChannelNotFoundError();
      const parsed = parseScope(scope);
      if (parsed.kind === 'unknown') throw new DocChannelNotFoundError();
      if (parsed.kind === 'room') {
        const owner = membership(parsed.id, { kind: 'operator', owner: currentOwner() });
        if (!owner || owner.archived) throw new DocChannelNotFoundError();
      }
      return { id: identity.id, scope };
    },
  };
  const grants = new DocChannelGrants({
    db: deps.db,
    store: channels,
    approvals: deps.approvals,
    authority: grantAuthority,
  });
  const downstream = new DocChannelDownstream(
    channels,
    createDocDownstreamAuthority(channels, authorization, grants, {
      principalCurrent,
      ownsInstallation: sameOwner,
      resolveScope: (scope) => deps.documents.lifecycle.resolveScope(scope),
      revalidateRuntime: (proof) => deps.revalidateRuntime?.(proof) ?? Promise.resolve(false),
    })
  );
  const service = new DocChannelService(deps.documents, channels, authorization, {
    ingest: new DocChannelIngest(channels),
    grants,
  });
  /** The one mapping from a named caller to the document channel's actor ({@link DocChannelHttpComposition.actorOf}). */
  const actorOf: DocChannelHttpComposition['actorOf'] = (who, binding) => {
    const owner = currentOwner();
    const ownerAccountId = owner.kind === 'user' ? owner.userId : null;
    if (who?.kind === 'agent') {
      const agent = deps.db.select().from(agents).where(eq(agents.id, who.agentId)).get();
      if (!agent || agent.status !== 'active')
        throw new DocChannelNotFoundError({ reason: 'not_operator' });
      // With no binding there is nothing to hold a later check to this agent.
      if (binding === undefined) throw new DocChannelNotFoundError({ reason: 'not_operator' });
      const principal = createServerPrincipal({
        kind: 'agent',
        owner,
        agentId: agent.id,
        agentPath: agent.projectPath,
      });
      // The binding ties every later check to this same token; it decides nothing else.
      tokens.set(principal, binding);
      return { surface: 'http', principal };
    }
    // The owner only: the person, or a program key of the owner's account,
    // which reaches here only to read (a key's writes are refused before). A
    // peer key, an approval token and nobody are never the owner.
    if ((who?.kind !== 'person' && who?.kind !== 'program') || who.accountId !== ownerAccountId)
      throw new DocChannelNotFoundError({ reason: 'not_operator' });
    return { surface: 'http', principal: createServerPrincipal({ kind: 'operator', owner }) };
  };
  return {
    fileWrites: new InstallationFileWrites(deps.db, {
      db: deps.db,
      documents: deps.documents,
      channels,
      authorization,
      installationId: deps.installationId,
    }),
    grants,
    downstream,
    channels,
    authorization,
    grantAuthority,
    service,
    routeControls: new DocRouteControls({
      db: deps.db,
      channels,
      grants,
      approvals: deps.approvals,
      authorization,
      readChannel: (documentId, actor) => service.readChannel(documentId, actor),
    }),
    actorOf,
    actor(caller, access) {
      // The room routes' ladder at this access (`resolveCaller`): it refuses an
      // agent token that does not verify, a key's write and, once an owner
      // exists, a write with no person session (DOR-3330). Its author is
      // discarded.
      try {
        deps.resolveRoomCaller(caller, access);
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'PERSON_SESSION_REQUIRED')
          throw Object.assign(new Error('A person session is required.'), {
            code: 'PERSON_SESSION_REQUIRED',
            status: 401,
          });
        throw error;
      }
      const owner = currentOwner();
      // Then the server's one caller order (`identifyCaller`, the order
      // `context.caller` is built by), with its own person rule: an agent's
      // token; an approval token names nobody; a key is a program, or a peer
      // for the legacy MCP key; then the person.
      const who = deps.identifyCaller(caller, {
        isPerson: deps.isPerson,
        ownerAccountId: () => (owner.kind === 'user' ? owner.userId : null),
        agentIdAt: (agentPath) => {
          const agent = deps.db
            .select()
            .from(agents)
            .where(eq(agents.projectPath, agentPath))
            .get();
          return agent?.status === 'active' ? agent.id : undefined;
        },
      });
      // An agent is bound to the token it came with, the same way the mount binds it.
      const raw = caller.headers['x-dorkos-agent'];
      const binding =
        who?.kind === 'agent' && typeof raw === 'string' ? agentCredentialDigest(raw) : undefined;
      return actorOf(who, binding);
    },
  };
}
