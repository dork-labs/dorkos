/** Honest next steps for settings an agent cannot change. */
const SCHEDULED_WAKE_SETTING = 'keepAwake.wakeForScheduledTasks';
export const SCHEDULED_WAKE_GUIDANCE =
  "DorkOS can't wake this computer for scheduled tasks yet. They only run while it's awake.";

const CLAUDE_AGENTS_SETTING = 'runtimes.claudeCode.maxWarmProcesses';
/** Where a person finds the row for how many Claude agents run at once, by the name it carries there. */
const CLAUDE_AGENTS_GUIDANCE =
  'A person can change how many Claude agents run at once in the Control Center, under "Claude agents at once".';

/** Match the exact setting path, including the Full gate's quoted path with its area label. */
export function isScheduledWake(setting: string): boolean {
  return setting === SCHEDULED_WAKE_SETTING || setting.startsWith(`\`${SCHEDULED_WAKE_SETTING}\``);
}

/** Whether a setting, in either form {@link isScheduledWake} reads, is the Claude agents limit. */
function isClaudeAgents(setting: string): boolean {
  return setting === CLAUDE_AGENTS_SETTING || setting.startsWith(`\`${CLAUDE_AGENTS_SETTING}\``);
}

/**
 * Explain the unavailable wake setting without offering to enable it, and name the row a person
 * uses for the Claude agents limit.
 *
 * @param settings - Plain paths or the gate's backtick-quoted paths with area labels.
 * @param fallback - Existing guidance for other settings.
 */
export function personSettingGuidance(settings: readonly string[], fallback: string): string {
  const named = [
    ...(settings.some(isScheduledWake) ? [SCHEDULED_WAKE_GUIDANCE] : []),
    ...(settings.some(isClaudeAgents) ? [CLAUDE_AGENTS_GUIDANCE] : []),
  ];
  if (named.length === 0) return fallback;
  return [
    ...named,
    ...(settings.some((setting) => !isScheduledWake(setting) && !isClaudeAgents(setting))
      ? ['A person can change the other settings in Settings.']
      : []),
  ].join(' ');
}
