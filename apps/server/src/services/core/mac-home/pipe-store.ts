/**
 * The pipes a Mac home reaches its agent computers through (spec
 * `space-computer-contract` §4.6, step W6), kept in `hub-relay/pipes.json`
 * beside the linked computers, owner-only, in a folder no agent tool may
 * write.
 *
 * A pipe is one way a far computer reaches this Mac: an SSH forward
 * (`ssh-forward`) or the local sealed computer's VM (`local-vm`). Each has an
 * id this Mac gives it, the origin the far computer dials (its own loopback
 * port for a forward, `192.168.5.2` and the pipe's port for the VM), the
 * loopback port the Mac listens on for it, and, once a computer has linked
 * through it, that computer's channel id. A pipe serves only the computer
 * linked through it.
 *
 * The remote access pipe is step W24's, and is not kept here yet.
 *
 * @module services/core/mac-home/pipe-store
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { withFileLock } from '@dorkos/shared/atomic-write';
import { RELAY_MAC_DIAL_PATH, homeOriginAllowed } from '@dorkos/shared/wire/link';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { logger } from '../../../lib/logger.js';

const FOLDER = 'hub-relay';
const FILE = 'pipes.json';
const FILE_MODE = 0o600;
const FOLDER_MODE = 0o700;

/** Most pipes one Mac keeps: one per computer it can link, as the hub's cap. */
export const MAC_HOME_MAX_PIPES = 32;

/** A pipe's id, as this Mac names it: never read from a request. */
export const PipeIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** One pipe, as stored. */
export const MacHomePipeSchema = z
  .strictObject({
    /** The store's own format. */
    v: z.literal(1),
    /** This Mac's name for the pipe. */
    pipeId: PipeIdSchema,
    /** Which kind of pipe: the `linkedVia` every link through it gets. */
    via: z.enum(['ssh-forward', 'local-vm']),
    /** The origin the far computer dials and signs, exactly. */
    farOrigin: z.string().max(256),
    /** The loopback port this Mac listens on for it; `0` picks one when it opens. */
    port: z.number().int().min(0).max(65_535),
    /** The channel id of the computer linked through it, once one has. */
    computerId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[\w.:-]+$/)
      .optional(),
  })
  .refine(
    (pipe) =>
      homeOriginAllowed(pipe.farOrigin, {
        role: 'agent-computer',
        linkedVia: pipe.via,
        dialPath: RELAY_MAC_DIAL_PATH,
      }),
    { message: 'the far origin is not one this pipe may name', path: ['farOrigin'] }
  )
  // The VM reaches this Mac's loopback at the same port it dials, so the two are one.
  .refine((pipe) => pipe.via !== 'local-vm' || String(pipe.port) === new URL(pipe.farOrigin).port, {
    message: 'a VM pipe listens on the port its far origin names',
    path: ['port'],
  });

/** See {@link MacHomePipeSchema}. */
export type MacHomePipe = z.infer<typeof MacHomePipeSchema>;

const FileSchema = z.array(MacHomePipeSchema).max(MAC_HOME_MAX_PIPES);

function filePath(dorkHome: string): string {
  return path.join(dorkHome, FOLDER, FILE);
}

/**
 * Every pipe this Mac keeps, or none when the file is missing. A file that is
 * there and does not parse reads as no pipes: nothing is served through a
 * pipe this Mac cannot read, and it fails closed.
 *
 * @param dorkHome - The data folder; defaults to the live one.
 */
export function readPipes(dorkHome: string = resolveDorkHome()): MacHomePipe[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath(dorkHome), 'utf8');
  } catch {
    return [];
  }
  try {
    const parsed = FileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the warning below.
  }
  logger.warn('[MacHome] The pipes could not be read, so none is served');
  return [];
}

/**
 * Change the stored pipes as one atomic write, under the file's lock.
 *
 * @param change - The new list, from the list as stored now.
 * @param dorkHome - The data folder; defaults to the live one.
 */
async function changePipes(
  change: (pipes: MacHomePipe[]) => MacHomePipe[],
  dorkHome: string
): Promise<MacHomePipe[]> {
  const dir = path.join(dorkHome, FOLDER);
  fs.mkdirSync(dir, { recursive: true, mode: FOLDER_MODE });
  fs.chmodSync(dir, FOLDER_MODE);
  return withFileLock(filePath(dorkHome), async (write) => {
    const next = FileSchema.parse(change(readPipes(dorkHome)));
    await write(JSON.stringify(next), { mode: FILE_MODE });
    return next;
  });
}

/**
 * Keep a pipe, replacing one with the same id. A pipe replaced keeps no
 * computer: what linked through the old one does not carry over.
 *
 * @param pipe - The pipe.
 * @param dorkHome - The data folder; defaults to the live one.
 */
export async function savePipe(
  pipe: Omit<MacHomePipe, 'v' | 'computerId'>,
  dorkHome: string = resolveDorkHome()
): Promise<MacHomePipe> {
  const stored = MacHomePipeSchema.parse({ v: 1, ...pipe });
  await changePipes(
    (pipes) => [...pipes.filter((p) => p.pipeId !== stored.pipeId), stored],
    dorkHome
  );
  return stored;
}

/**
 * Name the computer that linked through a pipe.
 *
 * @param pipeId - The pipe.
 * @param computerId - The linked computer's channel id.
 * @param dorkHome - The data folder; defaults to the live one.
 */
export async function bindPipeComputer(
  pipeId: string,
  computerId: string,
  dorkHome: string = resolveDorkHome()
): Promise<void> {
  await changePipes(
    (pipes) => pipes.map((p) => (p.pipeId === pipeId ? { ...p, computerId } : p)),
    dorkHome
  );
}

/**
 * Keep the port a pipe's listener bound when it was opened on any free one.
 *
 * @param pipeId - The pipe.
 * @param port - The bound loopback port.
 * @param dorkHome - The data folder; defaults to the live one.
 */
export async function setPipePort(
  pipeId: string,
  port: number,
  dorkHome: string = resolveDorkHome()
): Promise<void> {
  await changePipes(
    (pipes) => pipes.map((p) => (p.pipeId === pipeId && p.port === 0 ? { ...p, port } : p)),
    dorkHome
  );
}
