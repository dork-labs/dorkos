/**
 * The host agent's settings template names every DorkOS tool that runs without a card
 * (`contributing/official-community-host.md`, "The exact tool allowlist"). A tool added to the
 * safe list or the status reads, and to neither of the template's lists would run on a member's post, so this fails
 * until somebody decides which list it belongs in.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DORKOS_AGENT_TOOLS } from '../tool-gate/auto-allow.js';
import { NEVER_ASK_STATUS_READS_QUALIFIED } from '../tool-gate/never-ask-status-reads.js';

const TEMPLATE = fileURLToPath(
  new URL('../../../../../../../templates/community-host/claude-settings.json', import.meta.url)
);

describe('the community host settings template', () => {
  it('allows or denies every DorkOS tool that runs without a card', () => {
    const { permissions } = JSON.parse(readFileSync(TEMPLATE, 'utf8')) as {
      permissions: { allow: string[]; deny: string[] };
    };
    const named = new Set([...permissions.allow, ...permissions.deny]);
    // Claude Code names a tool to the model with `_` where its id has a dot, so rules use `_`.
    const callable = [...DORKOS_AGENT_TOOLS, ...NEVER_ASK_STATUS_READS_QUALIFIED].map((tool) =>
      tool.replaceAll('.', '_')
    );
    expect(callable.filter((tool) => !named.has(tool))).toEqual([]);
  });
});
