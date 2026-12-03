import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import { dorkosToolNameFor } from '../../../core/tool-names/tool-names.js';

type RelayToolRuntime = 'codex' | 'opencode' | 'doe';
const empty: ReadonlySet<string> = new Set();

/** Relay tool names eligible for prompt guidance, subject to the current turn's actual tool list. */
export const RELAY_PROMPT_TOOL_NAMES = [...RELAY_TRACE_TOOL_NAMES, ...RELAY_MESSAGE_TOOL_NAMES];

function renderGroup(
  tag: 'delivery_diagnostics' | 'relay_messaging',
  runtime: RelayToolRuntime,
  lines: string[]
): string {
  if (lines.length === 0) return '';
  const discovery = runtime === 'doe' ? 'Use tool_search to find these tools.\n' : '';
  return `<${tag}>\n${discovery}${lines.join('\n')}\n</${tag}>`;
}

/**
 * Name only the Relay tools actually offered to this turn by DorkOS.
 * @param runtime - The runtime whose tool names the model will see.
 * @param listed - The registered names this turn can discover.
 */
export function renderRelayToolGuidance(
  runtime: RelayToolRuntime,
  listed: ReadonlySet<string> = empty
): string {
  const [trace, metrics] = RELAY_TRACE_TOOL_NAMES;
  const diagnostics = [];
  if (listed.has(trace)) {
    diagnostics.push(
      `Read a message's delivery trace by message ID with ${dorkosToolNameFor(runtime, trace)}.`
    );
  }
  if (listed.has(metrics)) {
    diagnostics.push(
      `Read delivery counts and timing with ${dorkosToolNameFor(runtime, metrics)}.`
    );
  }
  const [endpoints, notify] = RELAY_MESSAGE_TOOL_NAMES;
  const messaging = [];
  if (listed.has(endpoints)) {
    messaging.push(
      `List registered message endpoints with ${dorkosToolNameFor(runtime, endpoints)}.`
    );
  }
  if (listed.has(notify)) {
    messaging.push(
      `${dorkosToolNameFor(runtime, notify)} sends a note through a linked chat or a DorkOS direct message.`
    );
  }
  return [
    renderGroup('delivery_diagnostics', runtime, diagnostics),
    renderGroup('relay_messaging', runtime, messaging),
  ]
    .filter(Boolean)
    .join('\n\n');
}
