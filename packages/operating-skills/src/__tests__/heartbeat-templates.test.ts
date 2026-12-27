import { describe, it, expect } from 'vitest';
import { format } from 'prettier';
import { HEARTBEAT_TEMPLATE_NAMES, renderHeartbeatTemplate } from '../heartbeat-templates.js';

// An agent can live in somebody's repo, and that repo may check formatting in
// CI, so the HEARTBEAT.md DorkOS writes has to pass a prettier check (DOR-3025).
describe('renderHeartbeatTemplate', () => {
  it.each(HEARTBEAT_TEMPLATE_NAMES)('writes a %s file prettier would not change', async (name) => {
    for (const report of ['daily', 'weekly', 'off'] as const) {
      const file = renderHeartbeatTemplate(name, { report });

      expect(await format(file, { parser: 'markdown' })).toBe(file);
    }
  });
});
