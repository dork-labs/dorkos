/**
 * DOR-3448: what `dorkos harness sync` prints for a package whose hooks no yes
 * could let run. It must not offer the `--allow-hooks` re-run, which would
 * record a yes that changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { formatWithheldBlock } from '../harness-consent.js';

const REQUEST = {
  projectPath: '/tmp/example-project',
  packageName: 'acme-tools',
  hooks: [{ event: 'Stop', command: 'echo done' }],
};

describe('formatWithheldBlock', () => {
  it('says an unpinnable package cannot be allowed, and how to run it instead', () => {
    // Seeded defect: drop the `unpinnable` branch, so this reads as not allowed yet.
    const out = formatWithheldBlock(
      { reason: 'unasked', request: REQUEST, notInstalledByDorkos: true, unpinnable: true },
      '/tmp/example-home'
    ).join('\n');

    expect(out).toContain("These can't be allowed, because DorkOS can't check what they run.");
    expect(out).toContain('  To run them, install the package through DorkOS.\n');
    // A dev link pins nothing, so it is offered only for a package of your own.
    expect(out).toContain(
      "  If it's a package you're developing, link its folder instead: dorkos marketplace link <folder>"
    );
    expect(out).not.toContain('--allow-hooks');
    expect(out).not.toContain('not allowed this package yet');
  });
});
