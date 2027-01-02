/**
 * What an Always allow covers, as the approval card lists it.
 *
 * @module dev/showcases/AlwaysAllowLists
 */
import type { AlwaysAllowScope } from '@dorkos/shared/types';
import { ApprovalPrompt } from '@/layers/features/ask';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { MOCK_SESSION_ID, TOOL_CALL_APPROVAL } from '../mock-chat-data';

/** Lists an Always allow can carry: one command, a mixed one, and every wide kind. */
const ALWAYS_ALLOW_LISTS: {
  name: string;
  scope: AlwaysAllowScope;
  command: string;
  adds: string[];
}[] = [
  { name: 'narrow', scope: 'project', command: 'npm test', adds: ['Bash(npm test *)'] },
  {
    name: 'mixed',
    scope: 'session',
    command: 'touch notes.md',
    adds: ['Bash(touch notes.md *)', 'folder: /projects/meeting-notes', 'mode: acceptEdits'],
  },
  {
    name: 'wide',
    scope: 'user',
    command: 'echo hi | bash',
    adds: [
      'Bash(npm run build -- --filter=meeting-notes --output-logs=errors-only)',
      'Bash(bash)',
      'Bash(xargs touch)',
      'Bash(python3 *)',
      'Bash(sudo *)',
      'WebSearch',
      'mcp__github__create_issue',
      'mcp__meeting_notes',
      'Bash',
    ],
  },
];

/** Each rule in plain words with the exact rule under it, widest first. */
export function AlwaysAllowLists() {
  return (
    <>
      <ShowcaseLabel>Always Allow — what it covers</ShowcaseLabel>
      <ShowcaseDemo>
        {ALWAYS_ALLOW_LISTS.map(({ name, scope, command, adds }) => (
          <ApprovalPrompt
            key={name}
            sessionId={MOCK_SESSION_ID}
            toolCallId={`${TOOL_CALL_APPROVAL.toolCallId}-covers-${name}`}
            toolName="Bash"
            input={JSON.stringify({ command })}
            approvalHasSuggestions
            approvalAlwaysAllowScope={scope}
            approvalAlwaysAllowAdds={adds}
          />
        ))}
      </ShowcaseDemo>
    </>
  );
}
