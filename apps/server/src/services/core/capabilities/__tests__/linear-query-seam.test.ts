/**
 * The checked Linear query's seam fails any module that is not on its list (DOR-5645, Security):
 * the gate-bypass scan holds the real tree (`gate-bypass-scan.test.ts`); this shows the same rule
 * refusing a module that reaches for the capability or the raw action, so the list is not decoration.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../../scripts/lib/code-only.mjs';
import { unlistedCallers } from './agent-shell-seam.js';
import { LINEAR_QUERY_LITERALS, LINEAR_QUERY_SEAM_EFFECTS } from './linear-query-seam.js';

const SRC = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every production `.ts` file under `apps/server/src`, as raw text. */
function productionFiles(dir = SRC): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productionFiles(full);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [[path.relative(SRC, full).split(path.sep).join('/'), readFileSync(full, 'utf8')]];
  });
}

/**
 * The files whose code, comments removed, says `word`. Only files whose raw text has the word are
 * lexed, so the scan stays fast on a loaded runner.
 */
function filesSaying(word: string): string[] {
  return productionFiles()
    .filter(([, text]) => text.includes(word))
    .filter(([file, text]) => lexWithoutComments(text, file).code.includes(word))
    .map(([file]) => file)
    .sort();
}

const effect = (call: string) => LINEAR_QUERY_SEAM_EFFECTS.find((entry) => entry.call === call)!;
const literal = (call: string) => LINEAR_QUERY_LITERALS.find((entry) => entry.call === call)!;

describe('the checked Linear query seam', () => {
  it('refuses another importer of the capability id', () => {
    const sources = [
      [
        'services/connectors/agent-shell/agent-shell-capabilities.ts',
        'input.linearQuery === undefined ? read : LINEAR_QUERY_CAPABILITY_ID',
      ],
      [
        'services/runtimes/claude-code/mcp-tools/capability-mcp-tools.ts',
        "import { LINEAR_QUERY_CAPABILITY_ID } from '../../../connectors/execution/linear-query/linear-query-capability.js';",
      ],
    ] as const;
    expect(unlistedCallers(effect('LINEAR_QUERY_CAPABILITY_ID'), sources)).toEqual([
      'services/runtimes/claude-code/mcp-tools/capability-mcp-tools.ts',
    ]);
  });

  it.each(LINEAR_QUERY_LITERALS.map((effect) => [effect.call, effect] as const))(
    'finds %s, quotes included, only in the files listed for it',
    (_call, effect) => {
      expect(filesSaying(effect.call)).toEqual(Object.keys(effect.allowed).sort());
    }
  );

  it('refuses any other file that names the raw GraphQL action', () => {
    const sources = [
      [
        'services/connectors/execution/linear-query/linear-query-authorization.ts',
        "'LINEAR_RUN_QUERY_OR_MUTATION'",
      ],
      [
        'services/connectors/execution/execution-capabilities.ts',
        "slug: 'LINEAR_RUN_QUERY_OR_MUTATION'",
      ],
    ] as const;
    expect(unlistedCallers(literal('LINEAR_RUN_QUERY_OR_MUTATION'), sources)).toEqual([
      'services/connectors/execution/execution-capabilities.ts',
    ]);
  });

  it('refuses any caller but the query capability that dispatches through a query preparer', () => {
    const sources = [
      [
        'services/connectors/execution/linear-query/linear-query-capability.ts',
        'broker.executeCheckedQuery(input, call)',
      ],
      [
        'services/connectors/execution/execution-capabilities.ts',
        'broker.executeCheckedQuery(input, call)',
      ],
    ] as const;
    expect(unlistedCallers(effect('executeCheckedQuery'), sources)).toEqual([
      'services/connectors/execution/execution-capabilities.ts',
    ]);
  });

  it('refuses another registrar of the capability', () => {
    const sources = [
      [
        'services/core/self-description/dorkos-registry.ts',
        'capabilities: [defineCapability(linearQueryCapabilitySpec(ports))]',
      ],
    ] as const;
    expect(unlistedCallers(effect('linearQueryCapabilitySpec'), sources)).toEqual([
      'services/core/self-description/dorkos-registry.ts',
    ]);
  });
});
