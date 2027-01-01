/**
 * The keys and tool calls the folder tests use.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/__tests__/folder-starts.fixtures
 */
import type { ToolCall } from '../../../folder-settings/__tests__/real-claude.fixtures.js';

/** A key's row at one level. */
const level = (asks: string, reach: string) =>
  ({
    reach: 'all',
    levelJson: JSON.stringify({ asks, reach }),
    wordsTrusted: false,
    files: true,
  }) as const;

/** A key at Act and a key at Full. */
export const KEYS = [
  { id: 'key-act', row: level('when-risky', 'edit') },
  { id: 'key-full', row: level('never', 'everything') },
];

/** A call that reads a file. */
export const read = (file: string): ToolCall => ({ name: 'Read', input: { file_path: file } });

/** A call that runs a command. */
export const bash = (command: string): ToolCall => ({ name: 'Bash', input: { command } });

/** A call that changes words in a file. */
export const edit = (file: string, from: string, to: string): ToolCall => ({
  name: 'Edit',
  input: { file_path: file, old_string: from, new_string: to },
});
