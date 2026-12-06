/** Installed commands and their request-local context for the local OpenCode sidecar. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { OpenCodePackageCommand } from './package-command-catalog.js';
import type { OpenCodeTurnBody } from './turn-input.js';

/** Stable native name for the exact verified installation and command. */
export function installedCommandReference(entry: OpenCodePackageCommand): string {
  const identity = [entry.projectRoot, entry.revision, entry.name, entry.template];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

/** Native alias for the exact installation selected by a person. */
export function installedCommandAlias(entry: OpenCodePackageCommand): string {
  return 'dorkos-installed-' + installedCommandReference(entry);
}

const registrationSchema = z.object({
  generation: z.string(),
  registrationId: z.string(),
  accepted: z.array(z.string()),
  refused: z.array(z.string()),
});

function bindingPath(root: string, kind: string, ...scope: string[]): string {
  return join(root, kind + '-' + createHash('sha256').update(JSON.stringify(scope)).digest('hex'));
}

/** OpenCode's ascending IDs have six time bytes followed by seven random bytes. */
export function nativeId(prefix: 'msg_' | 'prt_'): string {
  const time = BigInt.asUintN(48, BigInt(Date.now()) << 12n)
    .toString(16)
    .padStart(12, '0');
  return prefix + time + randomBytes(7).toString('hex');
}

/** Shares the local manager's private directory and shutdown lifetime. */
export class OpenCodeInstalledCommandBindings {
  constructor(private readonly root: () => string) {}

  /** Publish only the catalog that the installer currently verifies for this native directory. */
  async publish(cwd: string) {
    const { readOpenCodePackageCommands } = await import('./package-command-catalog.js');
    const directory = await realpath(cwd);
    const entries = await readOpenCodePackageCommands(directory);
    const definitions = entries.map((entry) => ({
      alias: installedCommandAlias(entry),
      template: entry.template,
      description: entry.description,
    }));
    const root = this.root();
    const target = bindingPath(root, 'commands', directory);
    // A directory already running this exact catalog keeps its native instance and servers.
    let generation: string = randomUUID();
    let unchanged = false;
    try {
      const previous = JSON.parse(await readFile(target, 'utf8'));
      if (
        previous.directory === directory &&
        typeof previous.generation === 'string' &&
        JSON.stringify(previous.definitions) === JSON.stringify(definitions)
      ) {
        generation = previous.generation;
        unchanged = true;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const temporary = target + '-' + generation;
    if (!unchanged) {
      try {
        await writeFile(temporary, JSON.stringify({ directory, generation, definitions }), {
          flag: 'wx',
          mode: 0o600,
        });
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return {
      generation,
      entries,
      async registration() {
        let contents: string;
        try {
          contents = await readFile(bindingPath(root, 'registration', directory), 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
          throw error;
        }
        const result = registrationSchema.parse(JSON.parse(contents));
        if (result.generation !== generation) return;
        const current = JSON.parse(await readFile(target, 'utf8'));
        return current.generation === generation ? result : undefined;
      },
    };
  }

  /** A native message owns only its system text and synthetic parts, until its turn releases them. */
  async bindMessage(
    cwd: string,
    sessionID: string,
    body: Pick<OpenCodeTurnBody, 'system' | 'parts'>
  ) {
    const directory = await realpath(cwd);
    const messageID = nativeId('msg_');
    const file = bindingPath(this.root(), 'message', directory, sessionID, messageID);
    const parts = body.parts
      .filter((part) => part.synthetic)
      .map(({ text }) => ({
        id: nativeId('prt_'),
        text,
      }));
    const handle = await open(file, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify({ system: body.system, parts }));
      } finally {
        await handle.close();
      }
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
    return { messageID, release: () => rm(file, { force: true }) };
  }
}

/** File-only hooks embedded beside the existing shell hook in the sidecar's generated plugin. */
export function installedCommandPlugin(root: string): string {
  return `
function commandPath(kind, ...scope) {
  const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  return join(${JSON.stringify(root)}, kind + '-' + key);
}
async function commandRecord(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
function commandHooks(directory) {
  let hasInstalledCommands = false;
  return {
    async config(config) {
      hasInstalledCommands = false;
      const catalog = await commandRecord(commandPath('commands', directory));
      if (!catalog || catalog.directory !== directory) return;
      const accepted = [];
      const refused = [];
      for (const { alias, template, description } of catalog.definitions) {
        if (Object.hasOwn(config.command ?? {}, alias)) {
          refused.push(alias);
          continue;
        }
        (config.command ??= {})[alias] = { template, description };
        accepted.push(alias);
      }
      hasInstalledCommands = accepted.length > 0;
      const file = commandPath('registration', directory);
      const temporary = file + '-' + randomUUID();
      try {
        const receipt = { generation: catalog.generation, registrationId: randomUUID(), accepted, refused };
        await writeFile(temporary, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async 'experimental.chat.messages.transform'(_input, { messages }) {
      if (!hasInstalledCommands) return;
      let latest;
      for (const message of messages) {
        if (message.info.role !== 'user') continue;
        if (
          !latest ||
          message.info.time.created > latest.info.time.created ||
          (message.info.time.created === latest.info.time.created && message.info.id > latest.info.id)
        ) latest = message;
      }
      if (!latest) return;
      const { sessionID, id: messageID } = latest.info;
      const binding = await commandRecord(commandPath('message', directory, sessionID, messageID));
      if (!binding) return;
      if (binding.system !== undefined) latest.info.system = binding.system;
      const missing = binding.parts.filter(({ id }) => !latest.parts.some((part) => part.id === id));
      const parts = missing.map(({ id, text }) => ({
        id, sessionID, messageID, type: 'text', synthetic: true, text,
      }));
      latest.parts.unshift(...parts);
    },
  };
}
`;
}
