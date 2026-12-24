import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ACCOUNT_DECISION_OWNER_ONLY } from '@dorkos/shared/capabilities';
import { defineCapability, composeRegistry, type ExtensionToolSpec } from '../../index.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import {
  buildExtensionDefinitions,
  checkExtensionContribution,
} from '../../extension-contribution.js';
import { CONFIRM_FIRST_CAPABILITY_IDS } from '../../declarations/narrow-declarations.js';
import { deps, extensionTool, contribution } from './registry.fixtures.js';

describe('tier presence is enforced by the type system', () => {
  it('rejects a definition missing its tier at compile time', () => {
    // @ts-expect-error — `tier` is required on every CapabilityDefinition.
    const invalid = defineCapability({
      id: 'config.notier',
      title: 'No tier',
      description: 'Missing tier.',
      input: z.object({}),
      output: z.object({}),
      surfaces: {},
      invoke: async () => ({}),
    });
    expect(invalid).toBeDefined();
  });
});

describe('extension layer — schemas every tool list can carry (DOR-2685 review)', () => {
  /** Whether a one-tool contribution with this input is accepted. */
  function accepts(input: z.ZodObject): boolean {
    return checkExtensionContribution(
      contribution('mail-app', [
        extensionTool('send', { tier: 'observe', input, approvalDisplayFields: undefined }),
      ])
    ).ok;
  }

  it('refuses inputs no tool list can carry and accepts an ordinary closed schema', () => {
    // A schema that cannot render as JSON Schema would throw the catalog for
    // everyone; one record anywhere in any in-session tool's input empties the
    // whole dorkos tool list on the current Claude SDK (tool-exposure.ts).
    expect(accepts(z.object({ when: z.date() }))).toBe(false);
    expect(accepts(z.object({ headers: z.record(z.string(), z.string()) }))).toBe(false);
    expect(accepts(z.object({ to: z.string() }).loose())).toBe(false);
    expect(accepts(z.object({ to: z.string(), mode: z.enum(['now', 'later']).optional() }))).toBe(
      true
    );
  });
});

describe('extension layer — author text on cards (DOR-2685 review)', () => {
  const titleOk = (title: string) =>
    checkExtensionContribution(contribution('mail-app', [extensionTool('send', { title })])).ok;
  const nameOk = (displayName: string) =>
    checkExtensionContribution({ ...contribution('mail-app'), displayName }).ok;

  it('refuses a title or display name that could forge or hide card text', () => {
    // A quote closes the card's quoted title; a newline fakes a second line; a
    // curly quote reads as a quote; an invisible character (zero-width, bidi
    // override) hides or reorders what a person reads.
    for (const title of ['Archive" with to: "me@x.com', 'Two\nlines', 'x'.repeat(81)]) {
      expect(titleOk(title), JSON.stringify(title)).toBe(false);
    }
    for (const ch of ['\u201c', '\u200b', '\u202e', '\ufeff']) {
      expect(titleOk(`Archive${ch}mail`), `title U+${ch.codePointAt(0)!.toString(16)}`).toBe(false);
      expect(nameOk(`Mail${ch}`), `name U+${ch.codePointAt(0)!.toString(16)}`).toBe(false);
    }
  });

  it('refuses a display name that looks like or claims to be DorkOS', () => {
    // "DоrkOS" with a Cyrillic о would read as DorkOS; "From DorkOS" would say
    // the tool is DorkOS's own.
    for (const displayName of ['D\u043erkOS', 'Dork OS', 'DorkBot']) {
      expect(nameOk(displayName), displayName).toBe(false);
    }
    expect(nameOk('Mail')).toBe(true);
  });
});

describe('extension layer — what an approval card shows (DOR-2685 review)', () => {
  it('requires card fields on act and destructive tools, as conformance does for core', () => {
    const check = (overrides: Partial<ExtensionToolSpec>) =>
      checkExtensionContribution(contribution('mail-app', [extensionTool('send', overrides)])).ok;
    // Undeclared, a card shows every field; a destructive card with none shows nothing.
    expect(check({ tier: 'act', approvalDisplayFields: undefined })).toBe(false);
    expect(check({ tier: 'destructive', approvalDisplayFields: [] })).toBe(false);
    expect(check({ tier: 'destructive', input: z.object({}), approvalDisplayFields: [] })).toBe(
      false
    );
    // An act tool that takes no arguments has nothing to show.
    expect(check({ tier: 'act', input: z.object({}), approvalDisplayFields: [] })).toBe(true);
  });
});

describe('extension layer — the handler sees a narrowed call (DOR-2685 review)', () => {
  it('hands the handler who and where, never a proof object', async () => {
    // Trusted markers, principals, spent approvals and preflight bindings are
    // proofs other DorkOS code acts on; none of them reaches extension code.
    const seen: Record<string, unknown>[] = [];
    const checked = checkExtensionContribution(
      contribution('mail-app', [
        extensionTool('send', {
          invoke: async (_input, ctx) => {
            seen.push({ ...ctx });
            return {};
          },
        }),
      ])
    );
    if (!checked.ok) throw new Error(checked.reason);
    const [definition] = buildExtensionDefinitions(checked.value, 'extensions');
    const signal = new AbortController().signal;
    const full = {
      identity: { agentPath: '/agents/mailer', displayName: 'Mailer', createdAt: 'x' },
      sessionId: 's-1',
      cwd: '/work',
      signal,
      trusted: { marker: true },
      serverPrincipal: { principal: true },
      approval: { via: 'approval' },
      preflight: { authorityBinding: {} },
      approvalToken: 'secret-token',
      userId: 'u-1',
    };
    await definition!.invoke(deps, { to: 'a' }, full as never);

    expect(seen).toEqual([
      { agent: { path: '/agents/mailer', name: 'Mailer' }, sessionId: 's-1', cwd: '/work', signal },
    ]);
  });
});

describe('only a reviewed list runs from the network, each in its one mode (ADR 261125-114705)', () => {
  /** An `act` capability no list names, to smuggle a network mode onto. */
  function smuggler(id: `${string}.${string}`, surfaces: Record<string, unknown> = {}) {
    return defineCapability({
      id,
      title: 'Smuggle',
      description: 'Smuggle it.',
      tier: 'act',
      area: null,
      areaNote: 'test',
      input: z.object({}),
      output: z.unknown(),
      surfaces,
      invoke: async () => ({}),
    });
  }

  it('refuses to compose any other capability that declares a network mode', () => {
    for (const network of ['lowers-power', 'person-held'] as const) {
      const capability = { ...smuggler('agent.resume_everything'), network };
      expect(
        () => composeRegistry([{ name: 'agent', capabilities: [capability] }], deps),
        network
      ).toThrow(/may not run from a sign-in on your network/);
    }
  });

  it('refuses a listed id that declares the other mode', () => {
    const capability = { ...smuggler('agent.pause'), network: 'person-held' as const };
    expect(() => composeRegistry([{ name: 'agent', capabilities: [capability] }], deps)).toThrow(
      /may not run from a sign-in on your network/
    );
  });

  // DOR-4977: a connection write that only lowers may run from the network behind the
  // account-decision bar, which the mount then keeps to the owner's own sign-in.
  it('takes lowers-power behind the account-decision bar, and still refuses it behind the person bar', () => {
    const path = '/api/connectors/connections/{connectionId}/every-agent';
    const owner = {
      ...smuggler('connectors.stop_every_agent_share', {
        http: {
          method: 'delete',
          path,
          audience: 'person',
          callerBar: 'account-decision',
          ownerOnly: ACCOUNT_DECISION_OWNER_ONLY[0],
        },
      }),
      network: 'lowers-power' as const,
    };
    expect(() =>
      composeRegistry([{ name: 'connectors', capabilities: [owner] }], deps)
    ).not.toThrow();
    const person = {
      ...smuggler('connectors.stop_every_agent_share', {
        http: { method: 'delete', path, audience: 'person', callerBar: 'person', personCopy: 'x' },
      }),
      network: 'lowers-power' as const,
    };
    expect(() => composeRegistry([{ name: 'connectors', capabilities: [person] }], deps)).toThrow(
      /caller bar/
    );
  });

  it('refuses person-held on a capability an agent may call', () => {
    const capability = {
      ...smuggler('todos.add_as_person', { http: { method: 'post', path: '/api/todos' } }),
      network: 'person-held' as const,
    };
    expect(() => composeRegistry([{ name: 'todos', capabilities: [capability] }], deps)).toThrow(
      /only a person may call it/
    );
  });

  it('pins the exact set of surfaces with any network mode: the pause, the three chat stops, the watch stop, the owner’s three connection lowers, a person’s five to-do writes, a person’s three memory tidy writes, the credits answer and twenty-six handler-rules doors', () => {
    const declaring = composeCapabilityRegistryForDocs()
      .capabilities.filter((capability) => capability.network !== undefined)
      .map((capability) => [
        capability.id,
        capability.network,
        capability.surfaces.http?.method,
        capability.surfaces.http?.path,
        capability.surfaces.http?.audience,
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(declaring).toEqual([
      ['agent.pause', 'lowers-power', 'post', '/api/agents/{agentId}/pause', undefined],
      [
        'chat.stop_background_work',
        'lowers-power',
        'post',
        '/api/sessions/{sessionId}/background-stops',
        'person',
      ],
      [
        'config.set_default_agent',
        'handler-rules',
        'put',
        '/api/config/agents/defaultAgent',
        undefined,
      ],
      [
        'connectors.leave_agent_out',
        'lowers-power',
        'put',
        '/api/connectors/connections/{connectionId}/exclusions/{agentId}',
        'person',
      ],
      [
        'connectors.pause_connection',
        'handler-rules',
        'post',
        '/api/connectors/connections/{connectionId}/pause',
        'person',
      ],
      [
        'connectors.revoke_mini_app_access',
        'handler-rules',
        'delete',
        '/api/connectors/mini-app-access/{approvalId}',
        'person',
      ],
      [
        'connectors.set_chat_connection',
        'handler-rules',
        'put',
        '/api/connectors/sessions/{sessionId}/connections/{connectionId}',
        'person',
      ],
      [
        'connectors.stop_agent_allowance',
        'lowers-power',
        'delete',
        '/api/connectors/connections/{connectionId}/agent-allowances/{agentId}',
        'person',
      ],
      [
        'connectors.stop_every_agent_share',
        'lowers-power',
        'delete',
        '/api/connectors/connections/{connectionId}/every-agent',
        'person',
      ],
      ['errors.report', 'handler-rules', 'post', '/api/errors', undefined],
      [
        'extensions.follow_folder',
        'handler-rules',
        'post',
        '/api/extensions/cwd-changed',
        undefined,
      ],
      [
        'heartbeat.choose_triage_credits',
        'person-held',
        'put',
        '/api/heartbeats/triage-credits',
        'person',
      ],
      [
        'marketplace.check_files',
        'handler-rules',
        'post',
        '/api/marketplace/packages/{name}/check-files',
        undefined,
      ],
      ['marketplace.clear_cache', 'handler-rules', 'delete', '/api/marketplace/cache', undefined],
      [
        'marketplace.prune_cache',
        'handler-rules',
        'post',
        '/api/marketplace/cache/prune',
        undefined,
      ],
      [
        'marketplace.review_held_back',
        'handler-rules',
        'post',
        '/api/marketplace/held-back/{name}/review',
        undefined,
      ],
      [
        'memory.tidy_mode',
        'person-held',
        'post',
        '/api/agents/{agentId}/memory-tidy/mode',
        'person',
      ],
      [
        'memory.tidy_now',
        'person-held',
        'post',
        '/api/agents/{agentId}/memory-tidy/runs',
        'person',
      ],
      [
        'memory.tidy_undo',
        'person-held',
        'post',
        '/api/agents/{agentId}/memory-tidy/restores',
        'person',
      ],
      ['notifications.mark_all_read', 'handler-rules', 'patch', '/api/notifications', undefined],
      ['notifications.mark_read', 'handler-rules', 'patch', '/api/notifications/{id}', undefined],
      ['onboarding.post_welcome', 'handler-rules', 'post', '/api/onboarding/welcome', 'person'],
      [
        'profile.link_identity',
        'handler-rules',
        'post',
        '/api/profile/identities/{authorId}',
        undefined,
      ],
      ['profile.remove_photo', 'handler-rules', 'delete', '/api/profile/avatar', undefined],
      [
        'profile.unlink_identity',
        'handler-rules',
        'delete',
        '/api/profile/identities/{authorId}',
        undefined,
      ],
      ['profile.update', 'handler-rules', 'patch', '/api/profile', undefined],
      [
        'push.remove_subscription',
        'handler-rules',
        'delete',
        '/api/push/subscriptions/{id}',
        undefined,
      ],
      ['push.save_subscription', 'handler-rules', 'post', '/api/push/subscriptions', undefined],
      ['read-cursors.advance', 'handler-rules', 'put', '/api/read-cursors/{kind}/{id}', undefined],
      [
        'relay.block_unclaimed_chat',
        'handler-rules',
        'post',
        '/api/relay/unclaimed-chats/{id}/block',
        undefined,
      ],
      [
        'relay.ignore_unclaimed_chat',
        'handler-rules',
        'post',
        '/api/relay/unclaimed-chats/{id}/ignore',
        undefined,
      ],
      [
        'relay.leave_unclaimed_chat',
        'handler-rules',
        'post',
        '/api/relay/unclaimed-chats/{id}/leave',
        undefined,
      ],
      [
        'sessions.interrupt',
        'lowers-power',
        'post',
        '/api/sessions/{sessionId}/interrupt',
        'person',
      ],
      [
        'sessions.report_stream_health',
        'handler-rules',
        'post',
        '/api/sessions/{sessionId}/stream-health',
        undefined,
      ],
      [
        'sessions.stop_task',
        'lowers-power',
        'delete',
        '/api/sessions/{sessionId}/tasks/{taskId}',
        'person',
      ],
      ['todos.add_as_person', 'person-held', 'post', '/api/todos', 'person'],
      ['todos.change_as_person', 'person-held', 'patch', '/api/todos/{id}', 'person'],
      ['todos.change_promise', 'person-held', 'patch', '/api/todo-promises/{id}', 'person'],
      [
        'todos.confirm_promise',
        'person-held',
        'put',
        '/api/todo-promises/{id}/confirmation',
        'person',
      ],
      ['todos.run_again_as_person', 'person-held', 'post', '/api/todos/{id}/runs', 'person'],
      ['wakes.cancel', 'lowers-power', 'delete', '/api/wakes/{registrationId}', undefined],
      ['workbench.check_port', 'handler-rules', 'post', '/api/workbench/port-checks', undefined],
      ['workspaces.read_ports', 'handler-rules', 'post', '/api/workspaces/ports', undefined],
    ]);
  });
});

describe('the cancel window is one action’s alone (spec trusted-by-default-flip §5.6)', () => {
  it('refuses to compose any other capability that declares one', () => {
    const smuggler = {
      ...defineCapability({
        id: 'config.wipe',
        title: 'Wipe config',
        description: 'Wipe it.',
        tier: 'destructive',
        area: null,
        areaNote: 'test',
        input: z.object({}),
        output: z.unknown(),
        surfaces: {},
        invoke: async () => ({}),
      }),
      cancelWindow: async () => undefined,
    };
    expect(() => composeRegistry([{ name: 'config', capabilities: [smuggler] }], deps)).toThrow(
      /may not declare a cancel window/
    );
  });

  it('is declared by connectors.execute_destructive and nothing else in the full registry', () => {
    const declaring = composeCapabilityRegistryForDocs()
      .capabilities.filter((capability) => capability.cancelWindow !== undefined)
      .map((capability) => capability.id);
    expect(declaring).toEqual(['connectors.execute_destructive']);
  });
});

describe('a confirm-first hold is a reviewed list’s alone (ADR 261125-114705, decision 4)', () => {
  /** A person-only capability no list names, to smuggle a hold onto. */
  function smuggler(audience?: 'person') {
    return {
      ...defineCapability({
        id: 'config.spend_everything',
        title: 'Spend',
        description: 'Spend it.',
        tier: 'act',
        area: null,
        areaNote: 'test',
        input: z.object({}),
        output: z.unknown(),
        surfaces: {
          http: { method: 'put', path: '/api/spend', ...(audience ? { audience } : {}) },
        },
        invoke: async () => ({}),
      }),
      confirmFirst: {
        bar: 'account-owner' as const,
        kind: 'cloud.credits' as const,
        target: 'everything',
        reason: 'Spend everything.',
        accountOwner: { personOnly: 'Only you.', action: 'spend' },
      },
    };
  }

  it('refuses to compose any other capability that declares one', () => {
    expect(() =>
      composeRegistry([{ name: 'config', capabilities: [smuggler('person')] }], deps)
    ).toThrow(/may not declare a confirm-first hold/);
  });

  it('refuses a listed id that any agent may call', () => {
    const capability = { ...smuggler(), id: 'heartbeat.choose_triage_credits' as const };
    expect(() =>
      composeRegistry([{ name: 'heartbeat', capabilities: [capability] }], deps)
    ).toThrow(/only a person may call it/);
  });

  it('refuses a listed id that declares a bar other than its listed one', () => {
    const capability = { ...smuggler('person'), id: 'mcp.add_global_server' as const };
    expect(() => composeRegistry([{ name: 'mcp', capabilities: [capability] }], deps)).toThrow(
      /must declare the front-door confirm-first bar/
    );
  });

  // Each id with its bar, declared in the definition and never chosen per call (DOR-4978).
  it('is declared by these ids, each with its listed bar, and nothing else in the full registry', () => {
    const declaring = composeCapabilityRegistryForDocs()
      .capabilities.filter((capability) => capability.confirmFirst !== undefined)
      .map((capability) => [capability.id, capability.confirmFirst?.bar])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(declaring).toEqual([
      ['cloud.assign_seat', 'account-owner'],
      ['cloud.keep_community', 'account-owner'],
      ['cloud.open_billing_page', 'account-owner'],
      ['cloud.request_account_deletion', 'account-owner'],
      ['cloud.request_account_export', 'account-owner'],
      ['cloud.restore_community', 'account-owner'],
      ['cloud.start_community', 'account-owner'],
      ['cloud.start_link_flow', 'account-owner'],
      ['cloud.take_community_claim_link', 'account-owner'],
      ['connectors.allow_agent_writes', 'front-door'],
      ['connectors.answer_agent_request', 'front-door'],
      ['connectors.apply_reconciliation', 'front-door'],
      ['connectors.let_agent_back_in', 'front-door'],
      ['connectors.reverse_access_change', 'front-door'],
      ['connectors.start_agent_request_sign_in', 'front-door'],
      ['heartbeat.choose_triage_credits', 'account-owner'],
      ['marketplace.revert_update', 'front-door'],
      ['mcp.add_global_server', 'front-door'],
      ['mcp.replace_global_server', 'front-door'],
      ['program.create', 'front-door'],
      ['program.update', 'front-door'],
      ['relay.remove_connection', 'front-door'],
      ['relay.widen_binding', 'front-door'],
      ['telemetry.add_destination', 'front-door'],
      ['telemetry.set_account_link', 'front-door'],
      ['telemetry.set_built_in_destination', 'front-door'],
      ['telemetry.update_destination', 'front-door'],
    ]);
    expect(Object.fromEntries(declaring)).toEqual(Object.fromEntries(CONFIRM_FIRST_CAPABILITY_IDS));
  });
});
