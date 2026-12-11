/**
 * The connected-apps block's shell sentence stays in step with the shell's reach (DOR-5645, the
 * PM's release-gate rule): a runtime whose turns offer their principal to the agent-shell doors
 * (Claude Code and Codex mint a chat-holding token) says a command in its shell reaches its apps,
 * and that `flow` reads Linear there with read-only queries that mark the turn. OpenCode and Doe
 * reach nothing from a shell, so they never say so.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import { AccountsAccessContext } from '../accounts-access-context.js';
import { renderContextEntry } from '../../claude-code/messaging/context-builder.js';
import { buildCodexPrompt } from '../../codex/turn-input.js';
import { buildOpenCodeParts } from '../../opencode/messaging/turn-input.js';
import { renderDoeContextEntry } from '../../doe/context.js';

const SENTENCE = "A command in this chat's own shell reaches this chat's connected apps";
const tools = {
  accessSnapshot: async () => ({ accountCount: 1, revision: 'r1' }),
} as unknown as ConnectorRuntimeTools;
const TURN = { serviceCatalog: true } as const;

const source = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('the shell sentence in the connected-apps block', () => {
  it('is set by exactly the runtimes whose turns the shell doors can reach', () => {
    // The conformance row: each runtime's own construction, against who offers a principal.
    expect(source('../../claude-code/claude-code-runtime.ts')).toContain(
      'new AccountsAccessContext({ shellReads: true })'
    );
    expect(source('../../codex/codex-runtime.ts')).toContain(
      'new AccountsAccessContext({ shellReads: true })'
    );
    expect(source('../../opencode/opencode-runtime.ts')).toContain('new AccountsAccessContext()');
  });

  it('reaches Claude Code and Codex turns, and never OpenCode or Doe', async () => {
    const shell = (
      await new AccountsAccessContext({ shellReads: true }).select(tools, 'a', 's', TURN)
    ).entry;
    const plain = (await new AccountsAccessContext().select(tools, 'a', 's', TURN)).entry;
    expect(renderContextEntry(shell)).toContain(SENTENCE);
    expect(buildCodexPrompt('q', { additionalContext: [shell] } as never)).toContain(SENTENCE);
    expect(renderContextEntry(shell)).toContain('read-only queries, and each one marks this turn');
    expect(
      // OpenCode's renderer drops it even if an entry ever carried it: its turns mint no chat token.
      JSON.stringify(buildOpenCodeParts('q', { additionalContext: [shell] } as never))
    ).not.toContain(SENTENCE);
    // Doe's renderer drops it even if an entry ever carried it: its shell reaches no app.
    expect(renderDoeContextEntry(shell)).not.toContain(SENTENCE);
    expect(renderContextEntry(plain)).not.toContain(SENTENCE);
  });
});
