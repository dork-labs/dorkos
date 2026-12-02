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
      .filter((file) =>
        /\b(decideTurnAccount|newChatAccount|openChatAccount)\(/.test(readFileSync(file, 'utf8'))
      )
      .map((file) => relative(SRC, file))
      .sort();
    expect(callers).toEqual(['services/runs/account-preview.ts', 'services/runs/admission.ts']);
    // The one other call is the preview's, which is pure and read-only by contract.
    const preview = readFileSync(join(SRC, 'services/runs/account-preview.ts'), 'utf8');
    expect(preview.match(/\bnewChatAccount\(/g) ?? []).toHaveLength(1);
    expect(preview.match(/\bopenChatAccount\(/g) ?? []).toHaveLength(1);
    expect(preview).not.toMatch(/from '\.\/(run-store|turn-port|effects\/)/);
  });

  // A room seat's automatic move asks the rule through the preview; only a
  // person's or an agent's own move names an account itself.
  it('leaves a room seat no account pick of its own before a turn or after a limit', () => {
    const mover = readFileSync(join(SRC, 'services/rooms/reseat/seat-mover.ts'), 'utf8');
    const automatic = mover.slice(
      mover.indexOf('async beforeTurn('),
      mover.indexOf('async options(')
    );
    expect(automatic).toContain('this.outlook(');
    expect(automatic).not.toMatch(/\b(pickReseatAccount|reseatCandidates|coreRanking)\(|ranking\(/);
  });
});
