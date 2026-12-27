/**
 * What the page capability tests share (spec `publish-and-share` §19, step
 * PS5): the real registry and gate, DorkOS Publish's own test service in
 * process, a temp data directory for the app's records, and the callers. Made-up
 * people: Maya owns the install, Juniper is her agent, and a script of Maya's
 * calls with a key.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { publishContentTypeFor, type PublishLimits } from '@dork-labs/cloud-api';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Logger } from '@dorkos/shared/logger';

import {
  createPublishTestService,
  type TestPublishKey,
} from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-service.js';
import { sha256 } from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-store.js';
import type { RequestFacts } from '../../../http/request-facts.js';
import type { AgentIdentity } from '../../core/agent-identity/agent-identity-service.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { buildCaller } from '../../core/capabilities/context/caller.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../core/capabilities/permission-enforcement.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/registry.js';
import {
  CapabilityGateRefusal,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../core/capabilities/tier-enforcement.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type {
  PublishCopyFailure,
  PublishCopyList,
  PublishCopyPort,
  PublishCopyRequest,
} from '../copy-port.js';
import { createPageRecordStore, pageDomain, publishingDomain } from '../index.js';
import '../../../__tests__/wire-member-directory.js';
import type { PageRecordStore } from '../page-records.js';
import type { PublishingDeps } from '../publishing-deps.js';
import { testDocThread } from './doc-thread-fixture.js';

/** Maya's key: every ability. */
export const MAYA_KEY = 'made-up-key-maya-0001';
/** A key of Maya's that may only read. */
export const READ_ONLY_KEY = 'made-up-key-maya-read';
/** The test service's origin. */
export const PUBLISH_ORIGIN = 'https://publish.example.invalid';
/** Juniper's agent id. */
export const JUNIPER_ID = '01KJ5Z8Y3M2N4P6Q8R0S2T4V6W';
/** Juniper's folder, for a fake copy maker. */
export const JUNIPER_FOLDER = '/made-up/agents/juniper';

/**
 * Juniper's turn, as an agent's call arrives: its identity and its chat.
 *
 * @param agentPath - Juniper's folder.
 */
export function asAgentAt(agentPath: string) {
  const identity: AgentIdentity = {
    agentPath,
    displayName: 'Juniper',
    createdAt: '2026-12-08T09:00:00.000Z',
  };
  return { identity, sessionId: 'chat-juniper-1' };
}

/** Juniper, at the fake copy maker's folder. */
export const AS_JUNIPER = asAgentAt(JUNIPER_FOLDER);

/** A request's facts, for the caller builder: no agent token, no approval token. */
function factsOf(user?: RequestFacts['user']): RequestFacts {
  return { headers: {}, user } as unknown as RequestFacts;
}

const CALLER_PORTS = {
  isPerson: () => true,
  ownerAccountId: () => 'acct-maya',
  agentIdAt: () => undefined,
};

/** Maya, as a door names a person, on a request that proves she is the owner. */
export const AS_MAYA = {
  callerPass: buildCaller(factsOf(), CALLER_PORTS),
  request: { ownerProven: true },
};

/** Robin, a guest in one of Maya's rooms: a person the request does not prove is the owner. */
export const AS_GUEST = {
  callerPass: buildCaller(
    factsOf({ userId: 'acct-robin', credential: 'cookie' } as RequestFacts['user']),
    CALLER_PORTS
  ),
  request: { ownerProven: false },
};

/** Maya's script, calling with a key: a program, never a person. */
export const AS_PROGRAM = {
  callerPass: buildCaller(
    factsOf({ userId: 'acct-maya', credential: 'api-key', credentialId: 'key-maya-script' }),
    CALLER_PORTS
  ),
};

/** A loose view of an answer, for reading fields in a test. */
export interface Fields {
  readonly [name: string]: Fields;
}

/** A capability's answer, or its refusal. */
export type Answer = { ok: true; value: Fields } | { ok: false; payload: Fields };

/**
 * The answer of a call that must run.
 *
 * @param answer - The call's answer.
 */
export function ran(answer: Answer): Fields {
  if (!answer.ok) throw new Error(`refused: ${JSON.stringify(answer.payload)}`);
  return answer.value;
}

/**
 * The refusal of a call that must be refused.
 *
 * @param answer - The call's answer.
 */
export function refused(answer: Answer): Fields {
  if (answer.ok) throw new Error(`ran: ${JSON.stringify(answer.value)}`);
  return answer.payload;
}

/** What the fake copy maker leaves out of Juniper's deck. */
export const DECK_LEFT_OUT = [
  { path: '.env', reason: 'secret_name' as const, words: 'a secret file' },
  { path: 'app.js.map', reason: 'source_map' as const, words: 'a source map' },
];

/** Juniper's deck, as an agent names it. */
export const DECK = { kind: 'web_files', path: 'deck' } as const;

/**
 * A fake copy maker: Juniper's `deck`, as the copy maker would answer it; any
 * other folder or path answers `not_found`.
 *
 * @param files - The deck's files, read at each copy, so a test can edit them.
 * @param seen - Where each request is kept.
 */
export function deckPort(
  files: () => Readonly<Record<string, string>>,
  seen: PublishCopyRequest[] = []
): PublishCopyPort {
  return {
    async copy(request): Promise<PublishCopyList | PublishCopyFailure> {
      seen.push(request);
      if (request.agentFolder !== JUNIPER_FOLDER || request.path !== 'deck') {
        return { ok: false, code: 'not_found' };
      }
      const copied = Object.entries(files()).map(([p, text]) => {
        const bytes = new TextEncoder().encode(text);
        const contentType = publishContentTypeFor(p) ?? 'text/plain; charset=utf-8';
        return { path: p, size: bytes.byteLength, sha256: sha256(bytes), contentType, bytes };
      });
      const totalBytes = copied.reduce((sum, f) => sum + f.size, 0);
      const fileCount = copied.length;
      const list = { files: copied, leftOut: DECK_LEFT_OUT, warnings: [], fileCount, totalBytes };
      return { ok: true, ...list, digest: 'copy' };
    },
  };
}

/** How one harness is built. */
export interface HarnessOptions {
  /** The copy maker behind the one port. */
  readonly copy: PublishCopyPort;
  /** The limits the test service states. */
  readonly limits?: Partial<PublishLimits>;
  /** Whether the test service lets a page open by link alone; it does by default. */
  readonly linkAvailable?: boolean;
  /** The app's records, over the harness's data directory; the real store by default. */
  readonly records?: (home: string) => PageRecordStore;
  /** The agents on this home, id to folder; Juniper at the fake folder by default. */
  readonly agents?: Readonly<Record<string, string>>;
  /** Deps that differ from the harness's own, such as a key store or a Cloud. */
  readonly deps?: (harness: PageHarness) => Partial<PublishingDeps>;
}

/** One audit row, as the deps were asked to write it. */
export interface AuditCall {
  readonly context: unknown;
  readonly input: RecordAuditInput;
}

/** The registry over the test service, and what the deps saw. */
export class PageHarness {
  /** The data directory for the app's records. */
  home = '';
  /** The account key this install holds. */
  key: string | undefined = MAYA_KEY;
  /** Whether a calling turn has read outside words. */
  readOutside = false;
  /** Every audit row written. */
  audits: AuditCall[] = [];
  /** Every turn marked as one that read outside words. */
  marked: unknown[] = [];
  /** Every line logged, so a test can check what never reaches a log. */
  logs: unknown[][] = [];
  /** DorkOS Publish's test service. */
  service!: ReturnType<typeof createPublishTestService>;
  /** The keys the test service knows; a test may add one, or end one. */
  serviceKeys: TestPublishKey[] = [];
  /** The registry, with the page and key domains. */
  registry!: CapabilityRegistry;

  /** @param defaults - How every build in this file is made. */
  constructor(private readonly defaults: HarnessOptions) {}

  /** Start clean: a new data directory, Maya's key, no rows. */
  reset(): void {
    this.home = mkdtempSync(path.join(tmpdir(), 'dorkos-publish-'));
    this.key = MAYA_KEY;
    this.readOutside = false;
    this.audits = [];
    this.marked = [];
    this.logs = [];
  }

  /**
   * Build the test service and the registry.
   *
   * @param options - What differs from this file's defaults.
   */
  build(options: Partial<HarnessOptions> = {}): void {
    const o = { ...this.defaults, ...options };
    this.serviceKeys = [
      {
        value: MAYA_KEY,
        id: 'key_1',
        accountId: 'acct_maya',
        label: 'maya-laptop',
        abilities: ['pages:read', 'pages:publish', 'pages:share', 'pages:narrow'],
      },
      {
        value: READ_ONLY_KEY,
        id: 'key_2',
        accountId: 'acct_maya',
        label: 'read-only',
        abilities: ['pages:read'],
      },
    ];
    this.service = createPublishTestService({
      keys: this.serviceKeys,
      limits: o.limits ?? {},
      ...(o.linkAvailable === false ? { linkAvailable: false } : {}),
    });
    const agents = o.agents ?? { [JUNIPER_ID]: JUNIPER_FOLDER };
    this.registry = composeRegistry([pageDomain, publishingDomain], {
      logger: this.recordingLogger(),
      publishingDeps: {
        copy: o.copy,
        records: o.records ? o.records(this.home) : createPageRecordStore(this.home),
        keys: {
          read: async () => this.key,
          set: async (k) => void (this.key = k),
          clear: async () => void (this.key = undefined),
        },
        serviceUrl: () => PUBLISH_ORIGIN,
        copyLimits: () => ({ versionBytes: 1_000_000, versionFiles: 100 }),
        docThread: testDocThread(),
        agentFolderOf: (id) => agents[id],
        agentIdOf: (folder) => Object.entries(agents).find(([, at]) => at === folder)?.[0],
        agentNameOf: (id) => (agents[id] ? `Agent ${id}` : undefined),
        pageRoomIdOf: () => undefined,
        channelNamed: () => undefined,
        turnReadOutsideWords: () => this.readOutside,
        recordMarkRefused: () => undefined,
        markOutside: (context) => void this.marked.push(context),
        audit: (context, input) => void this.audits.push({ context, input }),
        fetch: (input, init) => this.service.fetch(new Request(input, init)),
        ...o.deps?.(this),
      },
    });
  }

  /** A logger that keeps every line in {@link logs}. */
  private recordingLogger(): Logger {
    const keep = (...args: unknown[]) => void this.logs.push(args);
    return { info: keep, warn: keep, error: keep, debug: keep };
  }

  /**
   * Call one capability: its value, or its refusal.
   *
   * @param id - The capability.
   * @param input - Its input.
   * @param context - Who calls.
   */
  async call(id: string, input: unknown, context: object = {}): Promise<Answer> {
    try {
      return { ok: true, value: (await this.registry.invoke(id, input, context)) as Fields };
    } catch (error) {
      if (error instanceof CapabilityToolError)
        return { ok: false, payload: error.payload as Fields };
      if (error instanceof CapabilityGateRefusal)
        return { ok: false, payload: error.decision.payload as unknown as Fields };
      throw error;
    }
  }

  /**
   * Preview a source, then publish it with the digest the preview answered.
   *
   * @param context - Who publishes.
   * @param source - What.
   */
  async publish(context: object, source: object): Promise<Fields> {
    const { digest } = ran(await this.call('page.preview', { source, title: 'Q3 deck' }, context));
    const input = { source, title: 'Q3 deck', expectDigest: digest };
    return ran(await this.call('page.publish', input, context));
  }

  /**
   * Save a new version of a page from its own source.
   *
   * @param pageId - The page.
   * @param context - Who saves it.
   */
  async update(pageId: Fields, context: object): Promise<Answer> {
    const { digest } = ran(await this.call('page.preview', { pageId }, context));
    const { page } = ran(await this.call('page.get', { pageId }, context));
    const { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration } = page;
    const expect = { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration };
    return this.call('page.update', { pageId, expectDigest: digest, expect }, context);
  }
}

/**
 * A harness rebuilt for every test, with the gates every capability call runs.
 *
 * @param defaults - How it is built.
 */
export function usePageHarness(defaults: HarnessOptions): PageHarness {
  const harness = new PageHarness(defaults);
  beforeEach(() => {
    harness.reset();
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    harness.build();
  });
  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
    rmSync(harness.home, { recursive: true, force: true });
  });
  return harness;
}
