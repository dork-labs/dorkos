/**
 * What the process and DevTools doors on the capability mount do on this computer
 * (`services/core/runtime-doors/chat-doors/chat-process-capabilities.ts` and
 * `chat-devtools-capabilities.ts`, DOR-4978): the bodies of the hand routes
 * `POST /:id/fork`, `/reload-plugins`, `/process/switch`, `/devtools/ingest` and
 * `/devtools/action`, moved. `routes/sessions.ts` wires them.
 *
 * @module routes/session-process-control
 */
import type { MeshCore } from '@dorkos/mesh';

import type { ChatDevtoolsControl } from '../services/core/runtime-doors/chat-doors/chat-devtools-capabilities.js';
import type { ChatProcessControl } from '../services/core/runtime-doors/chat-doors/chat-process-capabilities.js';
import { devtoolsCaptureStore } from '../services/session/index.js';
import { recordChatFork } from '../services/work-graph/index.js';
import { runtimeOf } from './session-detail-control.js';
import { forkPlace } from './session-launcher.js';

/**
 * The process doors' work, less the read rule the session routes hand in.
 *
 * @param meshCore - The agent registry, which lists the homes a fork may not land in.
 * @param mayReadChat - The session read guard's rule, as the turn controls read it.
 * @param neverConfirmed - Whether a reload's error means the agent never answered, not that it failed.
 */
export function sessionProcessControl(
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  mayReadChat: ChatProcessControl['mayReadChat'],
  neverConfirmed: (err: unknown) => boolean
): ChatProcessControl {
  return {
    mayReadChat,
    async fork(chatId, { launcher, folderRefusal, cwd: named, request }) {
      // A fork runs where it is put, so only where its caller may run one (DOR-3644).
      const held = await folderRefusal?.(meshCore, [named]);
      if (held) return { refused: 'place', problem: held };
      const { cwd, refused } = await forkPlace(launcher, named, meshCore, chatId);
      if (refused) return { refused: 'place', problem: refused };
      const runtime = await runtimeOf(chatId);
      if ('refused' in runtime) return runtime;
      const internalId = runtime.getInternalSessionId(chatId) ?? chatId;
      try {
        const forked = await runtime.forkSession(cwd, internalId, request);
        if (!forked) return { refused: 'FORK_CHAT_NOT_FOUND' };
        recordChatFork(internalId, forked.id);
        return forked;
      } catch {
        return { refused: 'FORK_FAILED' };
      }
    },
    async reloadPlugins(chatId) {
      const runtime = await runtimeOf(chatId);
      if ('refused' in runtime) return runtime;
      if (!runtime.reloadPlugins) return { refused: 'RELOAD_NOT_SUPPORTED' };
      try {
        return (await runtime.reloadPlugins(chatId)) ?? { refused: 'RELOAD_NEEDS_A_MESSAGE' };
      } catch (err) {
        // Told apart from a plain failure because the two are different facts, and
        // the difference is the whole of what the caller can do next (DOR-1301). A
        // reload the agent never confirmed may still have happened: it was written
        // to a process that stopped answering, not refused. So the honest answer is
        // "no confirmation", not "failed".
        return { refused: neverConfirmed(err) ? 'not-confirmed' : 'RELOAD_FAILED' };
      }
    },
    // Spec `warm-process-lifecycle` D2a (DOR-2065). `false`: there was no running agent to switch.
    async switchNow(chatId) {
      const runtime = await runtimeOf(chatId);
      if ('refused' in runtime) return runtime;
      return { switched: runtime.switchWhenReady?.(chatId) === true };
    },
  };
}

/**
 * The DevTools doors' work: the one capture store agents' browser tools read.
 *
 * @param mayReadChat - The session read guard's rule, as the turn controls read it.
 */
export function sessionDevtoolsControl(
  mayReadChat: ChatDevtoolsControl['mayReadChat']
): ChatDevtoolsControl {
  return {
    mayReadChat,
    ingest: (chatId, captures, clientId) => devtoolsCaptureStore.ingest(chatId, captures, clientId),
    resolveAction: (result, clientId) => devtoolsCaptureStore.resolveAction(result, clientId),
  };
}
