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

import { logger } from '../lib/logger.js';
import type { ChatDevtoolsControl } from '../services/core/runtime-doors/chat-doors/chat-devtools-capabilities.js';
import type { ChatProcessControl } from '../services/core/runtime-doors/chat-doors/chat-process-capabilities.js';
import { carryEverOutside } from '../services/core/turn-power/mark-record/ever-outside.js';
import { recordsForCopy } from '../services/core/turn-power/seat-marks.js';
import { devtoolsCaptureStore } from '../services/session/index.js';
import { recordChatFork } from '../services/work-graph/index.js';
import { carryOriginRecord } from '../services/core/turn-power/chain-origin/origin-records.js';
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
      let copied: string | undefined;
      try {
        const keepRecords = recordsForCopy(chatId);
        const onCopied = (copyId: string) => {
          copied = copyId;
          keepRecords(copyId);
        };
        const forked = await runtime.forkSession(cwd, internalId, { ...request, onCopied });
        // A copy was made and could not be kept, or read back: not a chat that was never there.
        if (!forked) return { refused: copied ? 'FORK_FAILED' : 'FORK_CHAT_NOT_FOUND' };
        if (copied !== forked.id) keepRecords(forked.id);
        recordChatFork(internalId, forked.id);
        // `keepRecords` gave it the record kept under this chat's id; its runtime id may hold one too.
        carryEverOutside(internalId, forked.id);
        carryOriginRecord(internalId, forked.id);
        return forked;
      } catch (err) {
        // The error says when a copy could not be deleted either, so a leftover can be found.
        logger.warn('[fork] could not copy a chat', {
          from: chatId,
          copy: copied,
          error: err instanceof Error ? err.message : String(err),
        });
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
