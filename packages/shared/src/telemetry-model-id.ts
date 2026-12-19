/**
 * Which model ids telemetry may name, and how a raw id becomes one (DOR-5655).
 *
 * A model id is sent as itself only when it is a known public model, so a
 * version still shows (`claude-opus-5-5`). Anything else, such as a custom,
 * fine-tuned or local model's name, leaves as `other`. One list of shapes,
 * {@link TELEMETRY_MODEL_SHAPES}, decides both what a sender may keep and what
 * the ingest accepts, and names each shape's family, so `$ai_generation`'s
 * `$ai_model` and `agent_turn_completed`'s model family cannot drift apart.
 *
 * Every shape is anchored at both ends and every tail is closed: digits and a
 * fixed word list, never an open character class. No pattern is built from
 * input.
 *
 * Pure: safe for the browser, the server and the Edge.
 *
 * @module telemetry-model-id
 */

/** The model families a turn may name. Never the model id itself. */
export const TELEMETRY_MODEL_FAMILIES = [
  'claude-opus',
  'claude-sonnet',
  'claude-haiku',
  'claude-fable',
  'gpt',
  'gemini',
  'other',
] as const;

/** One of {@link TELEMETRY_MODEL_FAMILIES}. */
export type TelemetryModelFamily = (typeof TELEMETRY_MODEL_FAMILIES)[number];

/** What a model id becomes when it is not a known public model. */
export const TELEMETRY_OTHER_MODEL = 'other';

/** The longest raw model id considered at all; a longer one is `other`. */
const MAX_MODEL_ID_LEN = 64;

/** The provider prefixes stripped before matching, at most one of them, once. */
const PROVIDER_PREFIXES = ['anthropic/', 'openai/', 'google/'] as const;

/** One known model shape and the family it belongs to. */
interface TelemetryModelShape {
  readonly family: Exclude<TelemetryModelFamily, 'other'>;
  /** The shape's body, without anchors; anchored when compiled. */
  readonly source: string;
}

/** The known public model shapes, matched against a normalized id. */
export const TELEMETRY_MODEL_SHAPES: readonly TelemetryModelShape[] = [
  { family: 'claude-opus', source: String.raw`claude-opus-\d{1,2}(?:-\d{1,2})?` },
  { family: 'claude-sonnet', source: String.raw`claude-sonnet-\d{1,2}(?:-\d{1,2})?` },
  { family: 'claude-haiku', source: String.raw`claude-haiku-\d{1,2}(?:-\d{1,2})?` },
  { family: 'claude-fable', source: String.raw`claude-fable-\d{1,2}(?:-\d{1,2})?` },
  { family: 'gpt', source: String.raw`gpt-\d{1,2}(?:\.\d)?o?(?:-(?:mini|nano|turbo))?` },
  { family: 'gpt', source: String.raw`o\d(?:-mini)?` },
  { family: 'gemini', source: String.raw`gemini-\d(?:\.\d)?-(?:pro|flash)(?:-lite)?` },
];

const COMPILED_SHAPES = TELEMETRY_MODEL_SHAPES.map(
  (shape) => [shape.family, new RegExp(`^(?:${shape.source})$`)] as const
);

/**
 * Every value `$ai_model` may hold on the wire: a known shape, or `other`.
 * The ingest refuses anything else.
 */
export const TELEMETRY_MODEL_ID_PATTERN = new RegExp(
  `^(?:${TELEMETRY_OTHER_MODEL}|${TELEMETRY_MODEL_SHAPES.map((s) => s.source).join('|')})$`
);

/**
 * The family of an already normalized id, when it is a known shape.
 *
 * @param id - A normalized model id.
 */
export function telemetryModelShapeFamily(id: string): TelemetryModelFamily | undefined {
  return COMPILED_SHAPES.find(([, pattern]) => pattern.test(id))?.[0];
}

/**
 * Lowercase a raw id and take off what is not the model: one provider prefix
 * from the fixed list, a trailing `[…]` context note and a trailing date.
 * Returns `null` for an id too long to consider.
 */
function normalizeModelId(raw: string): string | null {
  if (raw.length > MAX_MODEL_ID_LEN) return null;
  let id = raw.toLowerCase();
  const prefix = PROVIDER_PREFIXES.find((p) => id.startsWith(p));
  if (prefix) id = id.slice(prefix.length);
  return id
    .replace(/\[[a-z0-9]{1,8}\]$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

/**
 * The model id a telemetry event may send for a raw id the runtime reported:
 * the normalized id when it is a known public model, `other` otherwise. Never
 * returns any part of an unknown id.
 *
 * @param raw - The model id as the runtime reported it.
 * @returns E.g. `claude-opus-5-5` for `claude-opus-5-5[1m]`.
 */
export function telemetryModelId(raw: string): string {
  const id = normalizeModelId(raw);
  return id !== null && telemetryModelShapeFamily(id) ? id : TELEMETRY_OTHER_MODEL;
}
