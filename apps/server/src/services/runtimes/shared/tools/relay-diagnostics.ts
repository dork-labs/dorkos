import { RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import { dorkosToolNameFor } from '../../../core/tool-names/tool-names.js';

type RelayDiagnosticsRuntime = 'codex' | 'opencode' | 'doe';
const empty: ReadonlySet<string> = new Set();

/**
 * Name only the delivery tools actually offered to this turn by DorkOS.
 *
 * @param runtime - The runtime whose tool names the model will see.
 * @param listed - The registered names this turn can discover.
 */
export function renderRelayDiagnostics(
  runtime: RelayDiagnosticsRuntime,
  listed: ReadonlySet<string> = empty
): string {
  const [trace, metrics] = RELAY_TRACE_TOOL_NAMES;
  const guidance = [];
  if (listed.has(trace)) {
    guidance.push(
      `Read a message's delivery trace by message ID with ${dorkosToolNameFor(runtime, trace)}.`
    );
  }
  if (listed.has(metrics)) {
    guidance.push(`Read delivery counts and timing with ${dorkosToolNameFor(runtime, metrics)}.`);
  }
  if (guidance.length === 0) return '';
  const discovery = runtime === 'doe' ? 'Use tool_search to find these tools.\n' : '';
  return `<delivery_diagnostics>\n${discovery}${guidance.join('\n')}\n</delivery_diagnostics>`;
}
