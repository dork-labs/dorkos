/** Native installed-command admission inside the existing directory turn lease. */
import type { OpencodeClient } from '@opencode-ai/sdk';
import {
  PackageCommandUnavailableError,
  type PackageCommandInvocation,
} from '@dorkos/shared/agent-runtime';
import type { CommandRegistry } from '@dorkos/shared/types';
import { resolveCommandIntent } from '@dorkos/shared/command-intents';
import { logger, logError } from '../../../../lib/logger.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import { unwrap } from '../sessions/session-mapper.js';
import { installedCommandAlias, installedCommandReference } from './installed-command-bindings.js';
import { readOpenCodePackageCommands } from './package-command-catalog.js';
import type { OpenCodeTurnBody } from './turn-input.js';

type Bindings = NonNullable<OpenCodeClientProvider['installedCommands']>;

/** List only the rows that the ordinary command-send verifier can resolve in this directory. */
export async function installedCommandRegistry(cwd?: string): Promise<CommandRegistry> {
  const entries = await readOpenCodePackageCommands(cwd);
  return {
    commands: entries
      .filter((entry) => !resolveCommandIntent(entry.name))
      .map((entry) => ({
        command: entry.name,
        fullCommand: '/' + entry.name,
        description: entry.description ?? '',
        packageCommandReference: installedCommandReference(entry),
      })),
    lastScanned: new Date().toISOString(),
  };
}

/** Resolve the immutable public choice without starting the sidecar. */
export async function resolveInstalledCommand(
  cwd: string | undefined,
  name: string
): Promise<string | undefined> {
  const entry = (await readOpenCodePackageCommands(cwd)).find((command) => command.name === name);
  return entry && installedCommandReference(entry);
}

/** Prepare only the requested revision, restoring managed registrations after an instance refresh. */
async function registerInstalledCommand(
  bindings: Bindings,
  client: OpencodeClient,
  directory: string,
  selected: PackageCommandInvocation,
  forgetManaged: () => void,
  signal: AbortSignal
) {
  const published = await bindings.publish(directory);
  const entry = published.entries.find(
    (e) => e.name === selected.name && installedCommandReference(e) === selected.reference
  );
  if (!entry) return;
  const alias = installedCommandAlias(entry);
  const { template, description } = entry;
  const query = { directory };
  async function registered() {
    const named = unwrap(await client.command.list({ query, signal }), 'command.list').filter(
      (command) => command.name === alias
    );
    const receipt = await published.registration();
    const command = named[0];
    return (
      named.length === 1 &&
      command !== undefined &&
      command.template === template &&
      (command.description ?? null) === (description ?? null) &&
      command.agent == null &&
      command.model == null &&
      command.subtask == null &&
      receipt?.accepted.includes(alias) === true &&
      !receipt.refused.includes(alias)
    );
  }
  if (!(await registered())) {
    // The plugin already saw this generation and refused the name (for example, a
    // pre-existing native command). Restarting the instance cannot resolve that.
    if (await published.registration()) return;
    const statuses = unwrap(await client.session.status({ query, signal }), 'session.status');
    if (Object.values(statuses).some((status) => status.type !== 'idle')) return;
    signal.throwIfAborted();
    if (unwrap(await client.instance.dispose({ query, signal }), 'instance.dispose') !== true)
      return;
    forgetManaged();
    if (!(await registered())) return;
  }
  return {
    async bind(sessionId: string, body: OpenCodeTurnBody) {
      const binding = await bindings.bindMessage(directory, sessionId, body);
      try {
        if (
          (await resolveInstalledCommand(directory, selected.name)) !== selected.reference ||
          !(await registered())
        )
          throw new PackageCommandUnavailableError();
        signal.throwIfAborted();
        return {
          ...binding,
          // The POST returns after the model answers. Its permission events must
          // be consumed while it is pending, through the ordinary turn stream.
          send() {
            return client.session.command({
              path: { id: sessionId },
              query,
              body: {
                messageID: binding.messageID,
                command: alias,
                arguments: selected.arguments,
                ...(body.model ? { model: body.model.providerID + '/' + body.model.modelID } : {}),
              },
            });
          },
        };
      } catch (error) {
        await binding.release();
        throw error;
      }
    },
  };
}

export type RegisteredCommand = NonNullable<Awaited<ReturnType<typeof registerInstalledCommand>>>;

/** An unavailable choice still lets the owner restore the directory's managed servers. */
export async function prepareInstalledCommand(
  bindings: Bindings | undefined,
  client: OpencodeClient,
  directory: string,
  selected: PackageCommandInvocation | undefined,
  forgetManaged: () => void,
  signal: AbortSignal
) {
  if (!bindings || !selected) return;
  try {
    return await registerInstalledCommand(
      bindings,
      client,
      directory,
      selected,
      forgetManaged,
      signal
    );
  } catch (error) {
    if (!signal.aborted)
      logger.warn('[OpenCodeRuntime] could not confirm installed command', logError(error));
  }
}
