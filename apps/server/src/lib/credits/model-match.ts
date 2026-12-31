import type { InferenceModel } from '@dork-labs/cloud-api';

/**
 * A model id without the bracketed variant marker a runtime's catalog may
 * append (`claude-opus-5-5[1m]`, the one-million-token context variant of
 * `claude-opus-5-5`). The marker selects a context window, not a model, so
 * credits that serve the model serve it.
 *
 * @param id - A model id as a catalog or the service names it.
 */
export function baseModelId(id: string): string {
  return id.replace(/(?:\[[^\]]*\])+$/, '');
}

/**
 * Keep the exact entry and its limits when a format lists several variants.
 * Older saved choices may carry a marker the catalog omits, such as `[1m]`.
 */
export function findCreditsModel(
  models: readonly InferenceModel[],
  id: string
): InferenceModel | undefined {
  return (
    models.find((model) => model.id === id) ??
    models.find((model) => baseModelId(model.id) === baseModelId(id))
  );
}
