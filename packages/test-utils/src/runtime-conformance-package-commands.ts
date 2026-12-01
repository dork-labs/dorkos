/**
 * Installed package commands (DOR-4440): the shared cases for a runtime that
 * declares `AgentRuntime.resolvePackageCommand`.
 *
 * Such a runtime answers only what the server's package-command source hands
 * it: a command whose text was checked against its install, by the name the
 * runtime offers it under, and nothing for any other name. With nothing wired
 * it answers nothing. Handed a command it cannot run, its turn throws
 * `PackageCommandUnavailableError` before anything is sent, so the launch path
 * shows the chat's "isn't available" line and never sends the words plainly.
 *
 * The source lives in the server, which this package cannot import, so the
 * runtime's own test file hands in `wire`.
 *
 * @module test-utils/runtime-conformance-package-commands
 */
import { describe, expect, it } from 'vitest';
import { PackageCommandUnavailableError, type AgentRuntime } from '@dorkos/shared/agent-runtime';

/** What a runtime's test file hands the package-command cases. */
export interface PackageCommandConformanceOpts {
  /** A runtime that can run installed commands here (the declaring runtime, fully set up). */
  makeRuntime: () => AgentRuntime;
  /** A runtime of the same type that cannot run them, as on a computer with nothing wired. */
  makeUnwiredRuntime: () => AgentRuntime;
  /** A real, empty project folder the runtime can read. */
  projectDir: () => Promise<string>;
  /**
   * Wire the server's source to answer one verified command in `projectRoot`
   * (package `qa-hello`, command `cmd`, inert text).
   *
   * @returns The name the runtime offers it under, and a function that unwires it.
   */
  wire(projectRoot: string): { name: string; unwire: () => void };
}

const UNKNOWN_REFERENCE = '0'.repeat(64);

/**
 * Run the package-command cases against one runtime type.
 *
 * @param name - The runtime's name, for the describe block.
 * @param opts - See {@link PackageCommandConformanceOpts}.
 */
export function runtimePackageCommandConformance(
  name: string,
  opts: PackageCommandConformanceOpts
): void {
  describe(`${name} — installed package commands (DOR-4440)`, () => {
    it('declares resolvePackageCommand', () => {
      expect(typeof opts.makeRuntime().resolvePackageCommand).toBe('function');
    });

    it('answers nothing while no verified source is wired', async () => {
      const runtime = opts.makeRuntime();
      const dir = await opts.projectDir();
      expect(await runtime.resolvePackageCommand!(dir, 'qa-hello-cmd')).toBeUndefined();
      const { commands } = await runtime.getCommands(false, dir);
      expect(commands.filter((row) => row.packageCommandReference)).toEqual([]);
    });

    it('answers a verified command by its name, and nothing for a name it does not hold', async () => {
      const runtime = opts.makeRuntime();
      const dir = await opts.projectDir();
      const { name: offered, unwire } = opts.wire(dir);
      try {
        const reference = await runtime.resolvePackageCommand!(dir, offered);
        expect(reference).toMatch(/^[a-f0-9]{64}$/u);
        expect(await runtime.resolvePackageCommand!(dir, offered + '-other')).toBeUndefined();
        const { commands } = await runtime.getCommands(false, dir);
        expect(commands.filter((row) => row.packageCommandReference)).toEqual([
          expect.objectContaining({
            fullCommand: '/' + offered,
            packageCommandReference: reference,
          }),
        ]);
      } finally {
        unwire();
      }
    });

    it('throws PackageCommandUnavailableError for a command it cannot run, and streams no words', async () => {
      const runtime = opts.makeUnwiredRuntime();
      const dir = await opts.projectDir();
      const turn = runtime.sendMessage('package-command-conformance', '/qa-hello-cmd', {
        cwd: dir,
        packageCommand: { reference: UNKNOWN_REFERENCE, name: 'qa-hello-cmd', arguments: '' },
      });
      const events: string[] = [];
      const drained = (async () => {
        for await (const event of turn) events.push(event.type);
      })();
      await expect(drained).rejects.toBeInstanceOf(PackageCommandUnavailableError);
      expect(events).not.toContain('text_delta');
    });
  });
}
