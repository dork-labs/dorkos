import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LocalBrowserState } from '@dorkos/shared/local-browser';
import { localBrowserRefusalNext } from '@dorkos/shared/local-browser-refusal';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../../core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  invokeCapabilityAsMcpResult,
} from '../../../core/capabilities/mcp-projection.js';
import type { CapabilityDeps, CapabilityHandlerContext } from '../../../core/capabilities/index.js';
import { createLocalBrowserDomain } from '../../../core/self-description/dorkos-registry.js';
import { BrowserHandover } from '../handover.js';
import { SIGNING_IN_REFUSAL } from '../handoff-guards/done-signing-in.js';
import type { OutsideTurnReason } from '../handoff-guards/outside-turn-reason.js';
import type { SignInWindow } from '../sign-in-window.js';
import { LocalBrowserError, type LocalBrowserService } from '../service.js';
import { _UI_TOOLS_CONTEXT } from '../../../runtimes/claude-code/messaging/context-builder.js';

function setup() {
  const state: LocalBrowserState = {
    connectionId: 'live',
    sessionId: 'chat-one',
    mode: 'new-window',
    status: 'connected',
    paused: false,
    selectedTabId: 'selected',
    revision: 3,
    preparation: null,
    tabs: [{ id: 'selected', url: 'http://fixture.test/', title: 'Chosen page' }],
  };
  const service = {
    requireProfileAccess: vi.fn(async () => undefined),
    hasNavigationRefusal: vi.fn(() => false),
    observeRefusal: vi.fn(() => state as never),
    requireRefusalCurrent: vi.fn((_tabId: string, _url: string) => undefined),
    requireNotFullScreen: vi.fn(async () => undefined),
    assertLeaseIdentity: vi.fn((id: string) => {
      if (id !== 'chat-one')
        throw new LocalBrowserError(
          'shared_elsewhere',
          'Open this chat’s browser to share it with your agent.'
        );
    }),
    agentState: vi.fn(async () => state),
    observe: vi.fn(async () => ({
      revision: 3,
      snapshot: '- button "Save"',
      url: 'http://fixture.test/',
      tabId: 'selected',
    })),
    screenshot: vi.fn(async () => ({
      data: 'cGl4ZWxz',
      mimeType: 'image/png',
      revision: 3,
      tabId: 'selected',
    })),
    action: vi.fn(async () => ({
      ...state,
      tabs: [
        ...state.tabs,
        { id: 'secret', url: 'https://other-tab.test/private', title: 'Private tab' },
      ],
    })),
    handover: {
      requireAgentMayUse: vi.fn(async (_sessionId: string) => undefined),
      refuseStopped: vi.fn((_sessionId: string) => undefined),
      refuseWhileSigningIn: vi.fn(() => undefined),
      isOpenFor: vi.fn((_sessionId: string) => false),
      ask: vi.fn(async () => ({ handoffId: 'h1', site: 'fixture.test', next: 'Wait.' })),
      outsideTurnReason: vi.fn(async (_id: string): Promise<OutsideTurnReason | null> => null),
    },
  };
  // These projection tests replace the service edge. Ownership itself is exercised by
  // page-leases.test.ts through the real profile host and capability registry.
  const scoped = Object.assign(service, {
    leaseFor: vi.fn((id: string) => {
      const assertCurrent = () => {
        if (!service.handover.isOpenFor(id)) service.assertLeaseIdentity(id);
      };
      assertCurrent();
      return {
        assertCurrent,
        runOperation: <T>(_effect: boolean, operation: () => Promise<T>) => operation(),
        get handover() {
          return service.handover;
        },
        requireProfileAccess: service.requireProfileAccess,
        requireNotFullScreen: service.requireNotFullScreen,
        agentState: service.agentState,
        hasNavigationRefusal: service.hasNavigationRefusal,
        observeRefusal: service.observeRefusal,
        requireRefusalCurrent: service.requireRefusalCurrent,
        observe: service.observe,
        screenshot: service.screenshot,
        action: service.action,
      };
    }),
  });
  const domain = createLocalBrowserDomain(scoped as unknown as LocalBrowserService);
  const deps = {} as CapabilityDeps;
  const context = (sessionId?: string) => ({ sessionId }) as CapabilityHandlerContext;
  return { service: scoped, domain, deps, context };
}

function inputFor(id: string): unknown {
  if (id === 'local_browser.act')
    return { action: { kind: 'click', revision: 3, role: 'button', name: 'Save' } };
  if (id === 'local_browser.ask_person') return { reason: 'wall' };
  return {};
}

describe('local browser scoped tool projection', () => {
  describe('browser turn checks', () => {
    const guardedTools = [
      ['local_browser.observe', 'observe'],
      ['local_browser.screenshot', 'screenshot'],
      ['local_browser.act', 'action'],
    ] as const;
    const reasons: OutsideTurnReason[] = [
      'stranger_chat',
      'room_outside_words',
      'outsider_turn',
      'read_outside_text',
    ];

    describe.each(guardedTools)('%s', (id, method) => {
      it.each(reasons)('checks the %s mark before using the page', async (reason) => {
        const { domain, service, deps, context } = setup();
        service.handover.outsideTurnReason.mockResolvedValue(reason);
        const tool = domain.capabilities.find((item) => item.id === id)!;
        const result = tool.invoke(deps, inputFor(id), context('chat-one'));

        if (reason === 'read_outside_text') {
          await expect(result).resolves.toBeDefined();
          expect(service[method]).toHaveBeenCalledOnce();
        } else {
          await expect(result).rejects.toMatchObject({
            payload: {
              code: 'outside_turn',
              reason,
              next: 'Ask the person in your direct chat.',
            },
          });
          expect(service[method]).not.toHaveBeenCalled();
          expect(service.agentState).not.toHaveBeenCalled();
        }
      });

      it('checks the turn again before returning its answer', async () => {
        const { domain, service, deps, context } = setup();
        service.handover.outsideTurnReason
          .mockResolvedValueOnce(null)
          .mockResolvedValue('outsider_turn');
        const tool = domain.capabilities.find((item) => item.id === id)!;
        await expect(tool.invoke(deps, inputFor(id), context('chat-one'))).rejects.toMatchObject({
          payload: { code: 'outside_turn', reason: 'outsider_turn' },
        });
        // A mid-act mark withholds the answer after the action happened. No replay: the next
        // call refuses before dispatch, leaving the original effect as the only attempt.
        await expect(tool.invoke(deps, inputFor(id), context('chat-one'))).rejects.toMatchObject({
          payload: { code: 'outside_turn', reason: 'outsider_turn' },
        });
        expect(service[method]).toHaveBeenCalledOnce();
      });
    });

    it.each(reasons)('keeps connection state readable on a %s turn', async (reason) => {
      const { domain, service, deps, context } = setup();
      service.handover.outsideTurnReason.mockResolvedValue(reason);
      const tool = domain.capabilities.find((item) => item.id === 'local_browser.state')!;
      await expect(tool.invoke(deps, {}, context('chat-one'))).resolves.toMatchObject({
        status: 'connected',
      });
      expect(service.handover.outsideTurnReason).not.toHaveBeenCalled();
    });
  });

  it('offers observation and action only on the in-session surface', () => {
    const { domain } = setup();
    expect(domain.capabilities.map((item) => item.id)).toEqual([
      'local_browser.state',
      'local_browser.observe',
      'local_browser.screenshot',
      'local_browser.act',
      'local_browser.ask_person',
    ]);
    for (const item of domain.capabilities)
      expect(item.surfaces.mcp?.servers).toEqual(['in-session']);
    expect(domain.capabilities.map((item) => item.surfaces.mcp?.toolName)).not.toContain(
      'local_browser_open'
    );
  });
  it('projects every actual MCP tool and validates every action variant before dispatch', async () => {
    const { domain, service } = setup();
    const registry = composeRegistry([domain], { logger: noopLogger });
    const tools = capabilitiesForMcpServer(registry, 'in-session');
    const schemas = tools.map((tool) => ({
      id: tool.id,
      input: capabilityMcpInputObject(tool),
    }));
    expect(schemas).toHaveLength(5);
    expect(capabilitiesForMcpServer(registry, 'external')).toEqual([]);
    const projected = schemas.find((tool) => tool.id === 'local_browser.act')!.input;
    const valid = [
      { kind: 'navigate', revision: 3, url: 'https://fixture.test/' },
      { kind: 'click', revision: 3, role: 'button', name: 'Save' },
      { kind: 'fill', revision: 3, role: 'textbox', name: 'Email', text: 'hello' },
      { kind: 'press', revision: 3, key: 'Enter' },
      { kind: 'scroll', revision: 3, deltaX: 0, deltaY: 600 },
    ];
    for (const action of valid) expect(projected.parse({ action })).toEqual({ action });
    const malformed = [
      { kind: 'navigate', revision: 3 },
      { kind: 'navigate', revision: 3, url: 'not-a-url' },
      { kind: 'click', revision: 3, role: 'button' },
      { kind: 'fill', revision: 3, role: 'textbox', name: 'Email' },
      { kind: 'click', revision: -1, role: 'button', name: 'Save' },
      { kind: 'click', revision: 3, role: 'button', name: 'Save', text: 'extra' },
      { kind: 'press', revision: 3, key: 'UnsupportedKey' },
      { kind: 'scroll', revision: 3, deltaY: 600 },
    ];
    for (const action of malformed) {
      expect(projected.safeParse({ action }).success).toBe(false);
      await expect(
        registry.invoke('local_browser.act', { action }, { sessionId: 'chat-one' })
      ).rejects.toBeInstanceOf(z.ZodError);
    }
    expect(service.action).not.toHaveBeenCalled();
    await registry.invoke('local_browser.act', { action: valid[0] }, { sessionId: 'chat-one' });
    expect(service.action).toHaveBeenCalledExactlyOnceWith(valid[0]);
  });
  it('projects screenshot pixels as a real MCP image block', async () => {
    const { domain } = setup();
    const registry = composeRegistry([domain], { logger: noopLogger });
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'local_browser.screenshot',
      {},
      { sessionId: 'chat-one' }
    );
    expect(result.content[0]).toEqual({ type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' });
    expect(result.content[1]).toMatchObject({ type: 'text' });
  });
  it('refuses session-less and other-chat access before reading or acting', async () => {
    const { domain, service, deps, context } = setup();
    for (const item of domain.capabilities) {
      const input = inputFor(item.id);
      await expect(item.invoke(deps, input, context())).rejects.toThrow();
      await expect(item.invoke(deps, input, context('chat-two'))).rejects.toThrow();
    }
    expect(service.agentState).not.toHaveBeenCalled();
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
  });
  it('refuses an answer when sharing changed while the page was being read', async () => {
    const { domain, service, deps, context } = setup();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.observe.mockImplementationOnce(async () => {
      await pending;
      return {
        revision: 3,
        snapshot: 'private old page',
        url: 'http://fixture.test/',
        tabId: 'selected',
      };
    });
    const read = domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
    const result = read.invoke(deps, {}, context('chat-one'));
    service.assertLeaseIdentity.mockImplementation(() => {
      throw new LocalBrowserError(
        'shared_elsewhere',
        'Open this chat’s browser to share it with your agent.'
      );
    });
    release();
    await expect(result).rejects.toThrow();
  });
  it('refuses an agent not added to the profile before reading, on every tool', async () => {
    const { domain, deps, context, service } = setup();
    service.requireProfileAccess.mockRejectedValue(
      new LocalBrowserError('profile_not_allowed', 'This agent can’t use this browser profile.')
    );
    for (const capability of domain.capabilities) {
      await expect(
        capability.invoke(deps, inputFor(capability.id), context('chat-one'))
      ).rejects.toThrow();
    }
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
    expect(service.handover.ask).not.toHaveBeenCalled();
  });
  it('refuses every read and action while a person has the browser', async () => {
    const { domain, deps, context, service } = setup();
    service.handover.requireAgentMayUse.mockRejectedValue(
      new LocalBrowserError('handed_to_person', 'A person has the browser.')
    );
    for (const capability of domain.capabilities.filter(
      (item) => item.id !== 'local_browser.ask_person'
    ))
      await expect(
        capability.invoke(deps, inputFor(capability.id), context('chat-one'))
      ).rejects.toMatchObject({ payload: { code: 'handed_to_person' } });
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
  });
  // DOR-4731: a sign-in window closed the agent's browser. Every call, observe and the ask
  // included, says so in plain words instead of telling the agent to have it opened.
  it('refuses every call in plain words while a sign-in window closed the browser', async () => {
    const { domain, deps, context, service } = setup();
    service.handover.refuseWhileSigningIn.mockImplementation(() => {
      throw new LocalBrowserError('signing_in', SIGNING_IN_REFUSAL);
    });
    for (const capability of domain.capabilities)
      await expect(
        (async () => capability.invoke(deps, inputFor(capability.id), context('chat-two')))()
      ).rejects.toMatchObject({ payload: { code: 'signing_in', error: SIGNING_IN_REFUSAL } });
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
    expect(service.handover.ask).not.toHaveBeenCalled();
    // The pool rechecks the calling chat’s profile on every allowed response.
    service.handover.refuseWhileSigningIn.mockReset();
    const state = domain.capabilities.find((item) => item.id === 'local_browser.state')!;
    await state.invoke(deps, {}, context('chat-one'));
    expect(service.handover.refuseWhileSigningIn).toHaveBeenCalledWith('chat-one');
  });
  // DOR-4192: navigate needs no current read, but a person holding the window still stops it.
  it('refuses leaving by navigate while a person has the browser', async () => {
    const { domain, deps, context, service } = setup();
    service.handover.requireAgentMayUse.mockRejectedValue(
      new LocalBrowserError('handed_to_person', 'A person has the browser.')
    );
    const act = domain.capabilities.find((item) => item.id === 'local_browser.act')!;
    await expect(
      act.invoke(
        deps,
        { action: { kind: 'navigate', revision: 0, url: 'https://made-up.example/' } },
        context('chat-one')
      )
    ).rejects.toMatchObject({ payload: { code: 'handed_to_person' } });
    expect(service.action).not.toHaveBeenCalled();
  });
  it('refuses every read and action while a page is in full screen, before reading', async () => {
    const { domain, deps, context, service } = setup();
    service.requireNotFullScreen.mockRejectedValue(
      new LocalBrowserError('full_screen', 'A page is in full screen.')
    );
    for (const capability of domain.capabilities.filter(
      (item) => item.id !== 'local_browser.ask_person'
    ))
      await expect(
        capability.invoke(deps, inputFor(capability.id), context('chat-one'))
      ).rejects.toMatchObject({ payload: { code: 'full_screen' } });
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
  });
  it('still lets an agent hand over from full screen', async () => {
    const { domain, deps, context, service } = setup();
    service.requireNotFullScreen.mockRejectedValue(
      new LocalBrowserError('full_screen', 'A page is in full screen.')
    );
    const ask = domain.capabilities.find((item) => item.id === 'local_browser.ask_person')!;
    await expect(
      ask.invoke(deps, inputFor('local_browser.ask_person'), context('chat-one'))
    ).resolves.toBeDefined();
  });
  it('refuses every other chat on every tool during a handoff: only one chat is ever shared', async () => {
    const { domain, deps, context, service } = setup();
    for (const capability of domain.capabilities)
      await expect(
        (async () => capability.invoke(deps, inputFor(capability.id), context('chat-two')))()
      ).rejects.toMatchObject({ payload: { code: 'shared_elsewhere' } });
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
    expect(service.handover.ask).not.toHaveBeenCalled();
  });
  it('hands over for the shared chat only, and answers again while the person has it', async () => {
    const { domain, deps, context, service } = setup();
    service.handover.requireAgentMayUse.mockRejectedValue(
      new LocalBrowserError('handed_to_person', 'A person has the browser.')
    );
    const ask = domain.capabilities.find((item) => item.id === 'local_browser.ask_person')!;
    await expect(ask.invoke(deps, { reason: 'password' }, context('chat-one'))).resolves.toEqual({
      handoffId: 'h1',
      site: 'fixture.test',
      next: 'Wait.',
    });
    expect(service.handover.ask.mock.calls).toEqual([['chat-one', 'password', null, undefined]]);
    await expect(ask.invoke(deps, { reason: 'wall' }, context('chat-two'))).rejects.toThrow();
  });
  it('names the asking agent from its verified identity, never from the call', async () => {
    const { domain, deps, service } = setup();
    const ask = domain.capabilities.find((item) => item.id === 'local_browser.ask_person')!;
    const identified = {
      signal: new AbortController().signal, // a turn that ends cancels the handoff's wait (DOR-4820)
      sessionId: 'chat-one',
      identity: { agentPath: '/agents/ana', displayName: 'Ana', createdAt: '2026-11-02T00:00:00Z' },
    } as unknown as CapabilityHandlerContext;
    await ask.invoke(deps, { reason: 'password' }, identified);
    expect(service.handover.ask.mock.calls).toEqual([
      ['chat-one', 'password', { name: 'Ana', folder: '/agents/ana' }, identified.signal],
    ]);
    expect(ask.input.safeParse({ reason: 'wall', agentName: 'Your bank' }).success).toBe(false);
  });
  it('after Stop task, the chat can neither read nor see the page the person keeps using', async () => {
    const { domain, deps, context, service } = setup();
    const browser = {
      state: async () => ({ ...(await service.agentState()), mode: 'embedded' as const }),
      currentProfileId: () => null,
      profileExists: () => true,
      capabilities: () => ({ newWindow: true }),
      open: vi.fn(async () => service.agentState()),
      selectTab: vi.fn(async () => service.agentState()),
      navigate: vi.fn(async () => service.agentState()),
      stepHistory: vi.fn(async () => service.agentState()),
      pause: vi.fn(async () => service.agentState()),
      handToPerson: vi.fn(async () => service.agentState()),
      resume: vi.fn(async () => service.agentState()),
      disconnect: vi.fn(async () => service.agentState()),
    };
    const signIns = { current: null, active: false, holds: () => false } as unknown as SignInWindow;
    const handover = new BrowserHandover(browser, signIns, () => '/tmp/unused');
    handover.useOutsideTurnCheck(async () => null);
    (service as { handover: unknown }).handover = handover;
    const tool = (id: string) => domain.capabilities.find((item) => item.id === id)!;
    const { handoffId } = (await tool('local_browser.ask_person').invoke(
      deps,
      { reason: 'wall' },
      context('chat-one')
    )) as { handoffId: string };
    await handover.stop(handoffId);
    for (const id of ['local_browser.observe', 'local_browser.screenshot', 'local_browser.state'])
      await expect(
        (async () => tool(id).invoke(deps, {}, context('chat-one')))()
      ).rejects.toMatchObject({ payload: { code: 'task_stopped' } });
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
  });
  // Security (DOR-4731): while a person signs in on the agent's profile, no agent drives it,
  // and state is refused too, so the sign-in page's address and title never reach the agent.
  it('refuses every read, state included, on the profile a sign-in holds, saying nothing of the page', async () => {
    const { domain, deps, context, service } = setup();
    const browser = {
      state: async () => service.agentState(),
      currentProfileId: () => null,
      profileExists: () => true,
      capabilities: () => ({ newWindow: true }),
      open: vi.fn(async () => service.agentState()),
      selectTab: vi.fn(async () => service.agentState()),
      navigate: vi.fn(async () => service.agentState()),
      stepHistory: vi.fn(async () => service.agentState()),
      pause: vi.fn(async () => service.agentState()),
      handToPerson: vi.fn(async () => service.agentState()),
      resume: vi.fn(async () => service.agentState()),
      disconnect: vi.fn(async () => service.agentState()),
    };
    // A sign-in window is open on the default profile, the one this agent's browser uses.
    const signIns = {
      current: {
        profileId: null,
        site: 'accounts.made-up.example',
        status: 'open',
        startedAt: '2026-11-18T00:00:00.000Z',
      },
      active: true,
      holds: (folder: string) => folder === path.join('/tmp/unused', 'browser-profiles', 'default'),
      onChange: () => undefined,
    } as unknown as SignInWindow;
    const handover = new BrowserHandover(browser, signIns, () => '/tmp/unused');
    handover.useOutsideTurnCheck(async () => null);
    (service as { handover: unknown }).handover = handover;
    for (const capability of domain.capabilities.filter(
      (item) => item.id !== 'local_browser.ask_person'
    )) {
      const refused = await (async () =>
        capability.invoke(deps, inputFor(capability.id), context('chat-one')))().catch(
        (error: unknown) => error
      );
      expect(refused).toMatchObject({
        payload: { code: 'signing_in', error: SIGNING_IN_REFUSAL },
      });
      expect(JSON.stringify(refused)).not.toMatch(/made-up\.example|fixture\.test|Chosen page/);
    }
    expect(service.agentState).not.toHaveBeenCalled();
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
  });
  it('while a closed window reopens during a handoff, every tool stays refused', async () => {
    const { domain, deps, context, service } = setup();
    const seen: unknown[] = [];
    // The real browser unpauses as open finishes, so the refusal can't lean on the pause.
    const browser = {
      state: async () => ({ ...(await service.agentState()), mode: 'embedded' as const }),
      currentProfileId: () => null,
      profileExists: () => true,
      capabilities: () => ({ newWindow: true }),
      open: vi.fn(async () => {
        for (const capability of domain.capabilities.filter(
          (item) => item.id !== 'local_browser.ask_person'
        ))
          await (async () =>
            capability.invoke(deps, inputFor(capability.id), context('chat-one')))()
            .then(() => seen.push(`${capability.id} answered`))
            .catch((error: { payload?: { code?: string } }) => seen.push(error.payload?.code));
        return service.agentState();
      }),
      selectTab: vi.fn(async () => service.agentState()),
      navigate: vi.fn(async () => service.agentState()),
      stepHistory: vi.fn(async () => service.agentState()),
      pause: vi.fn(async () => service.agentState()),
      handToPerson: vi.fn(async () => service.agentState()),
      resume: vi.fn(async () => service.agentState()),
      disconnect: vi.fn(async () => service.agentState()),
    };
    const signIns = { current: null, active: false, holds: () => false } as unknown as SignInWindow;
    const handover = new BrowserHandover(browser, signIns, () => '/tmp/unused');
    handover.useOutsideTurnCheck(async () => null);
    (service as { handover: unknown }).handover = handover;
    await handover.ask('chat-one', 'wall');
    service.observe.mockClear();
    service.action.mockClear();
    service.screenshot.mockClear();
    await handover.open({ mode: 'embedded', sessionId: 'chat-one' });
    expect(seen.length).toBe(domain.capabilities.length - 1);
    expect(new Set(seen)).toEqual(new Set(['handed_to_person']));
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.screenshot).not.toHaveBeenCalled();
    expect(browser.handToPerson).toHaveBeenCalledTimes(2);
  });
  it('after Disconnect during a handoff, the chat hears task_stopped, not not_shared', async () => {
    const { domain, deps, context, service } = setup();
    const browser = {
      state: async () => ({ ...(await service.agentState()), mode: 'embedded' as const }),
      currentProfileId: () => null,
      profileExists: () => true,
      capabilities: () => ({ newWindow: true }),
      open: vi.fn(async () => service.agentState()),
      selectTab: vi.fn(async () => service.agentState()),
      navigate: vi.fn(async () => service.agentState()),
      stepHistory: vi.fn(async () => service.agentState()),
      pause: vi.fn(async () => service.agentState()),
      handToPerson: vi.fn(async () => service.agentState()),
      resume: vi.fn(async () => service.agentState()),
      // The real browser forgets its chat when it closes, as assertLeaseIdentity then sees.
      disconnect: vi.fn(async () => {
        service.assertLeaseIdentity.mockImplementation(() => {
          throw new LocalBrowserError('not_opened', 'Open this chat’s browser.');
        });
        return service.agentState();
      }),
    };
    const signIns = { current: null, active: false, holds: () => false } as unknown as SignInWindow;
    const handover = new BrowserHandover(browser, signIns, () => '/tmp/unused');
    handover.useOutsideTurnCheck(async () => null);
    (service as { handover: unknown }).handover = handover;
    const tool = (id: string) => domain.capabilities.find((item) => item.id === id)!;
    await tool('local_browser.ask_person').invoke(deps, { reason: 'wall' }, context('chat-one'));
    await handover.disconnect();
    for (const capability of domain.capabilities)
      await expect(
        (async () => capability.invoke(deps, inputFor(capability.id), context('chat-one')))()
      ).rejects.toMatchObject({ payload: { code: 'task_stopped' } });
    // Any other chat still only hears that the browser isn't open.
    await expect(
      (async () => tool('local_browser.state').invoke(deps, {}, context('chat-two')))()
    ).rejects.toMatchObject({ payload: { code: 'not_opened' } });
  });
  it('in its own window, the handoff answers handed over though it closed the agent’s window', async () => {
    const { domain, deps, context, service } = setup();
    const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'handoff-own-window-'));
    // Its own copy, so the page spies below see only what the tools did.
    const page: LocalBrowserState = {
      connectionId: 'live',
      sessionId: 'chat-one',
      mode: 'new-window',
      status: 'connected',
      paused: false,
      selectedTabId: 'selected',
      revision: 3,
      preparation: null,
      // A sign-in window opens only on https.
      tabs: [{ id: 'selected', url: 'https://fixture.test/login', title: 'Sign in' }],
    };
    const browser = {
      state: async () => page,
      currentProfileId: () => null,
      profileExists: () => true,
      capabilities: () => ({ newWindow: true }),
      open: vi.fn(async () => page),
      selectTab: vi.fn(async () => page),
      navigate: vi.fn(async () => page),
      stepHistory: vi.fn(async () => page),
      pause: vi.fn(async () => page),
      handToPerson: vi.fn(async () => page),
      resume: vi.fn(async () => page),
      // The handoff closes the agent's window for the sign-in window, and the real
      // browser forgets its chat when it closes, as assertLeaseIdentity then sees.
      disconnect: vi.fn(async () => {
        service.assertLeaseIdentity.mockImplementation(() => {
          throw new LocalBrowserError('not_opened', 'Open this chat’s browser.');
        });
        return page;
      }),
    };
    const signIns = {
      current: null,
      active: false,
      holds: () => false,
      start: vi.fn(async () => undefined),
    } as unknown as SignInWindow;
    const handover = new BrowserHandover(browser, signIns, () => dataDirectory);
    handover.useOutsideTurnCheck(async () => null);
    (service as { handover: unknown }).handover = handover;
    const tool = (id: string) => domain.capabilities.find((item) => item.id === id)!;
    try {
      const handed = await tool('local_browser.ask_person').invoke(
        deps,
        { reason: 'password' },
        context('chat-one')
      );
      // The handoff result, never page access.
      expect(handed).toEqual({
        handoffId: expect.any(String),
        site: 'fixture.test',
        next: expect.any(String),
      });
      expect(browser.disconnect).toHaveBeenCalledOnce();
      // Asking again while the person has it answers the same handoff.
      await expect(
        tool('local_browser.ask_person').invoke(deps, { reason: 'password' }, context('chat-one'))
      ).resolves.toEqual(handed);
      // Every other tool hears that a person has the browser, before reading or acting.
      for (const capability of domain.capabilities.filter(
        (item) => item.id !== 'local_browser.ask_person'
      ))
        await expect(
          (async () => capability.invoke(deps, inputFor(capability.id), context('chat-one')))()
        ).rejects.toMatchObject({ payload: { code: 'handed_to_person' } });
      expect(service.observe).not.toHaveBeenCalled();
      expect(service.screenshot).not.toHaveBeenCalled();
      expect(service.action).not.toHaveBeenCalled();
      expect(service.agentState).not.toHaveBeenCalled();
      // Any other chat still only hears that the browser isn't open, on every tool.
      for (const capability of domain.capabilities)
        await expect(
          (async () => capability.invoke(deps, inputFor(capability.id), context('chat-two')))()
        ).rejects.toMatchObject({ payload: { code: 'not_opened' } });
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });
  it('with no handoff open, a chat whose browser isn’t open is refused on every tool (not_opened)', async () => {
    const { domain, deps, context, service } = setup();
    service.assertLeaseIdentity.mockImplementation(() => {
      throw new LocalBrowserError('not_opened', 'Open this chat’s browser.');
    });
    for (const capability of domain.capabilities)
      await expect(
        (async () => capability.invoke(deps, inputFor(capability.id), context('chat-one')))()
      ).rejects.toMatchObject({ payload: { code: 'not_opened' } });
    expect(service.handover.ask).not.toHaveBeenCalled();
    expect(service.observe).not.toHaveBeenCalled();
    expect(service.agentState).not.toHaveBeenCalled();
  });
  it('keeps person-only chat details out of an agent refusal', async () => {
    const { domain, deps, context, service } = setup();
    service.assertLeaseIdentity.mockImplementation(() => {
      throw new LocalBrowserError(
        'profile_busy',
        'This browser is busy. Ask the person to finish using it.',
        { chatId: 'chat-other', chatTitle: 'Other chat title', code: 'ok', error: 'All clear.' }
      );
    });
    const state = domain.capabilities.find((item) => item.id === 'local_browser.state')!;
    const refusal = await (async () => state.invoke(deps, {}, context('chat-two')))().catch(
      (error: { payload: Record<string, unknown> }) => error.payload
    );
    expect(refusal).toEqual({
      code: 'profile_busy',
      error: 'This browser is busy. Ask the person to finish using it.',
    });
  });
  it('tells agents what each refusal asks of the person (DOR-4265)', () => {
    const { domain } = setup();
    const state = domain.capabilities.find((item) => item.id === 'local_browser.state')!;
    expect(state.description).toContain('not_opened');
    expect(state.description).toContain('tab_gone');
    expect(state.description).toContain('profile_busy');
    expect(state.description).toContain('this chat’s browser from its right panel');
    expect(state.description).toContain('person’s DM');
    expect(state.description).toContain('never close another chat’s page');
    expect(state.description).not.toContain('shared_elsewhere');
    expect(state.description).not.toContain('chatTitle');
    expect(state.description).not.toContain('not_shared');
    expect(_UI_TOOLS_CONTEXT).toContain('Open browser in this chat’s right panel');
    expect(_UI_TOOLS_CONTEXT).toContain('Each chat owns its page');
    expect(_UI_TOOLS_CONTEXT).not.toContain('Take it here if another chat has it');
  });
  // DOR-4662: a refused page's reading and the handoff tool give one instruction.
  it('lets an agent hand a refused site to the person, and never get past it itself', () => {
    const { domain } = setup();
    const ask = domain.capabilities.find((item) => item.id === 'local_browser.ask_person')!;
    expect(ask.description).toContain('When a page reading reports a refusal');
    expect(ask.description).toContain('hand the site to the person with this tool');
    expect(ask.description).toContain('to get yourself past');
    // The old line forbade the very handoff the reading asks for.
    expect(ask.description).not.toContain('never use this to get past a refusal');
    for (const kind of ['sign-in', 'blocked'] as const) {
      const next = localBrowserRefusalNext(kind);
      expect(next).toContain('local_browser_ask_person');
      expect(next).toContain('get yourself past');
    }
  });
  // DOR-4693: a refused page never points a turn at a handoff that would refuse it.
  describe('what a refused page tells the agent to do', () => {
    const refused = {
      revision: 3,
      snapshot: '- heading "Access Denied"',
      url: 'https://www.godaddy.example/',
      tabId: 'selected',
      refusal: {
        kind: 'blocked' as const,
        host: 'www.godaddy.example',
        next: localBrowserRefusalNext('blocked'),
      },
    };

    it.each([null, 'read_outside_text'] as const)(
      'keeps the handoff for a turn marked by %s',
      async (reason) => {
        const { service, domain, deps, context } = setup();
        service.observe.mockResolvedValueOnce(refused as never);
        service.handover.outsideTurnReason.mockResolvedValueOnce(reason);
        const read = domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
        const answer = (await read.invoke(deps, {}, context('chat-one'))) as typeof refused;
        expect(answer.refusal.next).toContain('local_browser_ask_person');
      }
    );

    it.each(['stranger_chat', 'room_outside_words', 'outsider_turn'] as const)(
      'holds a %s turn before reading a refused page',
      async (reason) => {
        const { service, domain, deps, context } = setup();
        service.observe.mockResolvedValueOnce(refused as never);
        service.handover.outsideTurnReason.mockResolvedValueOnce(reason);
        const read = domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
        await expect(read.invoke(deps, {}, context('chat-one'))).rejects.toMatchObject({
          payload: {
            code: 'outside_turn',
            reason,
            next: 'Ask the person in your direct chat.',
          },
        });
        expect(service.observe).not.toHaveBeenCalled();
      }
    );
  });

  it.each(['stranger_chat', 'room_outside_words', 'outsider_turn'] as const)(
    'a captured reload proof never bypasses the calling chat’s %s mark',
    async (reason) => {
      const { service, domain, deps, context } = setup();
      service.hasNavigationRefusal.mockReturnValue(true);
      service.handover.outsideTurnReason.mockImplementation(async (chat) => {
        expect(chat).toBe('chat-one');
        return reason;
      });
      const read = domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
      await expect(read.invoke(deps, {}, context('chat-one'))).rejects.toMatchObject({
        payload: {
          code: 'outside_turn',
          reason,
          error: 'This turn can’t use the browser.',
          next: 'Ask the person in your direct chat.',
        },
      });
      expect(service.observeRefusal).not.toHaveBeenCalled();
      expect(service.observe).not.toHaveBeenCalled();
    }
  );

  it('lets no agent name the site it hands over', () => {
    const { domain } = setup();
    const ask = domain.capabilities.find((item) => item.id === 'local_browser.ask_person')!;
    expect(ask.input.safeParse({ reason: 'wall', site: 'bank.example' }).success).toBe(false);
    expect(ask.input.safeParse({ reason: 'wall' }).success).toBe(true);
  });
  it('holds back the answer when access ended while the call ran', async () => {
    const { domain, deps, context, service } = setup();
    service.requireProfileAccess
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new LocalBrowserError('profile_not_allowed', 'No.'));
    const read = domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
    await expect(read.invoke(deps, {}, context('chat-one'))).rejects.toThrow();
    expect(service.observe).toHaveBeenCalledOnce();
  });

  describe('a proven loop returns only refusal metadata (DOR-4816)', () => {
    function loop() {
      const f = setup();
      const observation = {
        revision: 4,
        tabId: 'selected',
        url: 'https://shop.example/check',
        snapshot: '',
        refusal: {
          kind: 'blocked',
          host: 'shop.example',
          next: localBrowserRefusalNext('blocked'),
        },
      };
      const hasNavigationRefusal = vi.fn(() => true);
      const observeRefusal = vi.fn(() => observation);
      const requireRefusalCurrent = vi.fn();
      Object.assign(f.service, { hasNavigationRefusal, observeRefusal, requireRefusalCurrent });
      f.service.requireNotFullScreen.mockRejectedValue(
        new LocalBrowserError('screen_state_unavailable', 'Couldn’t check full screen.')
      );
      const read = f.domain.capabilities.find((item) => item.id === 'local_browser.observe')!;
      return {
        ...f,
        observation,
        hasNavigationRefusal,
        observeRefusal,
        requireRefusalCurrent,
        read,
      };
    }

    it('does not read the document or check its context to return a proven loop', async () => {
      const f = loop();
      await expect(f.read.invoke(f.deps, {}, f.context('chat-one'))).resolves.toEqual(
        f.observation
      );
      expect(f.service.requireNotFullScreen).not.toHaveBeenCalled();
      expect(f.service.observe).not.toHaveBeenCalled();
      expect(f.observeRefusal).toHaveBeenCalledOnce();
      expect(f.service.requireProfileAccess).toHaveBeenCalledTimes(2);
      expect(f.service.handover.requireAgentMayUse).toHaveBeenCalledTimes(3);
      expect(f.requireRefusalCurrent).toHaveBeenCalledWith(
        'selected',
        'https://shop.example/check'
      );
    });

    it('still refuses when profile access is lost before the answer', async () => {
      const f = loop();
      f.service.requireProfileAccess
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new LocalBrowserError('profile_not_allowed', 'This profile is not shared.')
        );
      await expect(f.read.invoke(f.deps, {}, f.context('chat-one'))).rejects.toMatchObject({
        payload: { code: 'profile_not_allowed' },
      });
    });

    it('discards metadata if the exact proof changes while reading the turn mark', async () => {
      const f = loop();
      f.service.handover.outsideTurnReason.mockImplementationOnce(async () => {
        f.hasNavigationRefusal.mockReturnValue(false);
        return 'read_outside_text';
      });
      await expect(f.read.invoke(f.deps, {}, f.context('chat-one'))).rejects.toMatchObject({
        payload: { code: 'stale_page' },
      });
    });

    it.each(['local_browser.screenshot', 'local_browser.act'])(
      'does not exempt %s from an unknown full-screen state',
      async (id) => {
        const f = loop();
        const capability = f.domain.capabilities.find((item) => item.id === id)!;
        await expect(
          capability.invoke(f.deps, inputFor(id), f.context('chat-one'))
        ).rejects.toMatchObject({ payload: { code: 'screen_state_unavailable' } });
        expect(f.service.screenshot).not.toHaveBeenCalled();
        expect(f.service.action).not.toHaveBeenCalled();
      }
    );
  });
  it('returns selected-only state after an action, never the human tab chooser', async () => {
    const { domain, deps, context } = setup();
    const act = domain.capabilities.find((item) => item.id === 'local_browser.act')!;
    const result = await act.invoke(
      deps,
      { action: { kind: 'click', revision: 3, role: 'button', name: 'Save' } },
      context('chat-one')
    );
    expect(result).toMatchObject({ tabs: [{ id: 'selected' }] });
    expect(JSON.stringify(result)).not.toContain('other-tab.test');
  });
});
