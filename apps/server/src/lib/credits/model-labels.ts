import type { InferenceModel } from '@dork-labs/cloud-api';

// A display convention only. Never use a label to infer availability or choose a model.
const CLAUDE_LABEL =
  /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{4})(\d{2})(\d{2}))?(\[1m\])?$/;

function readableName({ id, displayName }: InferenceModel): string {
  if (displayName !== id) return displayName;
  const match = CLAUDE_LABEL.exec(displayName);
  if (!match) return displayName;
  const [, family, major, minor, year, month, day, variant] = match;
  const name = family.charAt(0).toUpperCase() + family.slice(1);
  const version = minor ? major + '.' + minor : major;
  const edition = year ? ` · ${year}-${month}-${day}` : '';
  return `Claude ${name} ${version}${edition}${variant ? ' · 1M variant' : ''}`;
}

/** Keep curated names and fall back to the original if a generated name would hide a distinct choice. */
export function withCreditsModelLabels(models: readonly InferenceModel[]): InferenceModel[] {
  // Single-line picker labels collapse runs of whitespace.
  const names = new Set(
    models.map((model) => model.displayName.trim().replace(/\s+/g, ' ').toLowerCase())
  );
  return models.map((model) => {
    const displayName = readableName(model);
    if (displayName === model.displayName || names.has(displayName.toLowerCase())) return model;
    return { ...model, displayName };
  });
}
