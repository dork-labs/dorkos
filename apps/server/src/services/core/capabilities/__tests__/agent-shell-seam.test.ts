/**
 * The agent-shell principal seam fails any module that is not on its list (DOR-5645, Security):
 * the gate-bypass scan holds the real tree (`gate-bypass-scan.test.ts`); this shows the same rule
 * refusing a module that reaches for the seam, so the list is not decoration.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_SHELL_SEAM_EFFECTS, unlistedCallers } from './agent-shell-seam.js';

const effect = (call: string) => AGENT_SHELL_SEAM_EFFECTS.find((entry) => entry.call === call)!;

describe('the agent-shell principal seam', () => {
  it('refuses another module that imports or reads the principal lookup', () => {
    const sources = [
      ['startup/steps/work-graph.ts', 'agentShellPrincipals: { forChat: chatPrincipalFor }'],
      [
        'services/rooms/room-capabilities.ts',
        "import { chatPrincipalFor } from '../runtimes/connectors/chat-principals.js';",
      ],
    ] as const;
    expect(unlistedCallers(effect('chatPrincipalFor'), sources)).toEqual([
      'services/rooms/room-capabilities.ts',
    ]);
  });

  it('refuses a capability other than the three doors that reads the port', () => {
    const sources = [
      [
        'services/connectors/agent-shell/agent-shell-capabilities.ts',
        'deps.agentShellPrincipals.forChat(chat.chatId)',
      ],
      [
        'services/connectors/execution/execution-capabilities.ts',
        'deps.agentShellPrincipals?.forChat(id)',
      ],
    ] as const;
    expect(unlistedCallers(effect('agentShellPrincipals'), sources)).toEqual([
      'services/connectors/execution/execution-capabilities.ts',
    ]);
  });

  it('refuses a module that offers a principal it does not own', () => {
    const sources = [
      ['services/relay/relay-turns/port-runtime.ts', "registerChatPrincipal('c1', entry)"],
    ] as const;
    expect(unlistedCallers(effect('registerChatPrincipal('), sources)).toEqual([
      'services/relay/relay-turns/port-runtime.ts',
    ]);
  });

  it('does not read a name that only contains the token', () => {
    const sources = [['services/x.ts', 'myChatPrincipalFor(1)']] as const;
    expect(unlistedCallers(effect('chatPrincipalFor'), sources)).toEqual([]);
  });
});
