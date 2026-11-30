/**
 * One decider for a turn's account (DOR-5190): only admission acts on the
 * account rule. The one other caller is the space face's read-only preview,
 * named here, which a caller may use to choose how to start and nothing else.
 * A new caller of the rule fails this until it is admission's or is named.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../../', import.meta.url));

/** Every non-test source file under `src/`. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('who calls the turn account rule', () => {
  it('is admission, and the space face’s preview by name', () => {
    const callers = sources(SRC)
      .filter((file) => /\b(decideTurnAccount|newChatAccount)\(/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
      .sort();
    expect(callers).toEqual(['services/runs/admission.ts', 'services/runs/turn-port.ts']);
    const port = readFileSync(join(SRC, 'services/runs/turn-port.ts'), 'utf8');
    expect(port.match(/\bnewChatAccount\(/g) ?? []).toHaveLength(1);
    // The one call sits in the preview, which is read-only by contract.
    const preview = port.slice(port.indexOf('async accountOutlook('));
    expect(preview.indexOf('newChatAccount(')).toBeLessThan(preview.indexOf('\n  }\n'));
  });
});
