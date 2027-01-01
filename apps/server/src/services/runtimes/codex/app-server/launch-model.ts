/** Account-aware launch selection on the same app-server process as the turn. */
import { z } from 'zod';
import type { StreamEvent, SessionSettings } from '@dorkos/shared/types';
import { listCodexModels } from '../model-catalog.js';
import type { CodexJsonRpcClient } from './json-rpc-client.js';
import type { CodexAppServerProcess } from './process-pool.js';
import type { CodexTurnRequest } from '../transport/codex-transport.js';
import type { ServerNotification } from './protocol/methods.js';
import { logger } from '../../../../lib/logger.js';

const ModelConfigSchema = z.object({
  model: z.string().nullable().optional(),
  model_provider: z.string().nullable().optional(),
  model_providers: z.record(z.string(), z.unknown()).nullable().optional(),
});

/** A verified replacement, or the original settings when availability is unknown. */
export interface LaunchModel {
  settings: SessionSettings;
  replacement?: { from: string | undefined; to: string; label: string };
}

/**
 * Validate a built-in OpenAI account choice against its live model list.
 * Unknown discovery leaves Codex's existing typed model-error recovery in charge.
 *
 * @param client - Initialized process that will load and run the thread.
 * @param cwd - Project whose effective config Codex reads.
 * @param settings - Explicit DorkOS settings, ahead of the effective config default.
 * @param signal - Cancel waiting when the person stops the turn.
 */
async function resolveLaunchModel(
  client: CodexJsonRpcClient,
  cwd: string,
  settings: SessionSettings,
  signal: AbortSignal
): Promise<LaunchModel> {
  try {
    const result = await client.request('config/read', { cwd }, { signal, timeoutMs: 15_000 });
    const config = ModelConfigSchema.parse(result.config);
    // Custom endpoints own their model names. Never replace them using OpenAI's catalog.
    const provider = config.model_provider ?? 'openai';
    if (provider !== 'openai' || config.model_providers?.[provider] !== undefined)
      return { settings };
    const chosen = settings.model ?? config.model ?? undefined;
    const models = await listCodexModels(client, { signal });
    if (chosen !== undefined && models.some((model) => model.value === chosen)) return { settings };
    const fallback = models.find((model) => model.isDefault);
    if (!fallback) return { settings };
    return {
      settings: { ...settings, model: fallback.value },
      replacement: { from: chosen, to: fallback.value, label: fallback.displayName },
    };
  } catch {
    // A failed query proves no model unavailable. Let Codex report its own error.
    return { settings };
  }
}

/** A model-selection persistence refusal, rendered by the turn's normal closing path. */
export interface ModelSaveError {
  message: string;
  code: string;
}

/** Selection before a thread loads, then its report before inference starts. */
export interface PreparedLaunchModel {
  request: CodexTurnRequest;
  report(): AsyncGenerator<StreamEvent, ModelSaveError | undefined>;
  begin(): ModelSaveError | undefined;
  observe(notification: ServerNotification, threadId: string, turnId: string | undefined): void;
}

/** A prepared choice lost ownership before the turn could use it. */
export const CODEX_MODEL_CHANGED: ModelSaveError = {
  message: 'Your model or account changed. Send your message again.',
  code: 'codex_model_changed',
};
const UNSAVED: ModelSaveError = {
  message: 'Codex couldn’t save the model choice. Send your message again to retry.',
  code: 'codex_model_save_unavailable',
};

/** Account model choices and their once-per-session notices at the launch seam. */
export class CodexLaunchModels {
  private readonly announced = new Map<string, string>();
  private readonly accounts = new WeakMap<CodexAppServerProcess, symbol>();

  constructor(private readonly current: (process: CodexAppServerProcess) => boolean) {}

  /** The same process and home can report a different sign-in during preparation. */
  accountChanged(process: CodexAppServerProcess): void {
    this.accounts.set(process, Symbol());
  }

  /** Resolve only personal prompt turns; credits and compaction retain their own model rules. */
  async prepare(
    process: CodexAppServerProcess,
    request: CodexTurnRequest,
    mode: 'turn' | 'compact'
  ): Promise<PreparedLaunchModel> {
    const personal = request.launch.home === 'person' && mode === 'turn';
    const first = mode === 'turn' ? request.firstResponse : undefined;
    const account = this.accounts.get(process);
    const owns = (threadId?: string) =>
      first !== undefined &&
      !request.signal.aborted &&
      Boolean(process.spec.onCredits) === (request.launch.home === 'credits') &&
      this.accounts.get(process) === account &&
      this.current(process) &&
      first.owns(threadId);
    let establish: (() => void) | undefined;
    const selection = personal
      ? await resolveLaunchModel(process.client, request.cwd, request.settings, request.signal)
      : { settings: request.settings };
    return {
      request: { ...request, settings: selection.settings },
      report: () =>
        this.report(
          `${process.key}\u0000${request.sessionId}`,
          selection.replacement,
          request.onModelReplacement,
          request.signal,
          first ? owns : undefined
        ),
      begin() {
        try {
          if (request.creditsModelCurrent?.() === false) return CODEX_MODEL_CHANGED;
          if (!first) return;
          if (!owns()) return CODEX_MODEL_CHANGED;
          establish = first.attempt();
          if (!establish) return CODEX_MODEL_CHANGED;
        } catch {
          return UNSAVED;
        }
      },
      observe(notification, threadId, turnId) {
        if (!establish || !turnId) return;
        if (
          notification.method !== 'item/agentMessage/delta' &&
          notification.method !== 'item/completed'
        )
          return;
        // A completed agent message can carry the entire reply without a delta.
        // Both events must belong to the returned main turn, not a sibling.
        const params = notification.params as {
          threadId: string;
          turnId: string;
          itemId?: string;
          delta?: string;
          item?: { type: string; id?: string; text?: unknown };
        };
        if (params.threadId !== threadId || params.turnId !== turnId) return;
        if (notification.method === 'item/agentMessage/delta') {
          if (!params.itemId || !params.delta?.trim()) return;
        } else {
          const item = params.item;
          if (
            item?.type !== 'agentMessage' ||
            !item.id ||
            typeof item.text !== 'string' ||
            !item.text.trim()
          )
            return;
        }
        const commit = establish;
        establish = undefined;
        try {
          if (owns(threadId)) commit();
        } catch {
          logger.warn('[CodexAppServer] could not record the first model response');
        }
      },
    };
  }

  private async *report(
    key: string,
    replacement: LaunchModel['replacement'],
    remember: CodexTurnRequest['onModelReplacement'],
    signal: AbortSignal,
    owns?: () => boolean
  ): AsyncGenerator<StreamEvent, ModelSaveError | undefined> {
    if (!replacement || signal.aborted) return;
    const { from, to, label } = replacement;
    try {
      if (owns && !owns()) return CODEX_MODEL_CHANGED;
      const saving = remember?.(to);
      if (saving) await saving;
    } catch {
      return UNSAVED;
    }
    const signature = JSON.stringify([from, to]);
    if (!signal.aborted && from !== undefined && this.announced.get(key) !== signature) {
      this.announced.set(key, signature);
      yield {
        type: 'model_substituted',
        data: { from, fromName: from, to, toName: label, reason: 'account-not-available' },
      };
    }
  }
}
