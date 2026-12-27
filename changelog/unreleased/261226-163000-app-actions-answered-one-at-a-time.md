---
covers:
  - 'fix(approvals): connected-app prompts offer Allow once only'
---

### Changed

- When Claude Code asks about an action in a connected app, like sending an email, you now answer each one. The card no longer shows Always Allow

### Note for people upgrading

- If you chose Always Allow for a connected-app action in Claude Code, it asks again after you update, unless the chat is set to Full autonomy. A chat or schedule set to Never ask refuses the action instead, so check any that rely on one. To let an agent change Linear issues without asking, open your Linear account in Connections and look for "Issues without asking". There's no setting like that for other apps yet
