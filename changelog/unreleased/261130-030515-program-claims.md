---
covers:
  - 'feat(server): sessions outside DorkOS claim work with their own API key (DOR-5463)'
  - "fix(server): a call with an agent's token beside a program's key keeps none of its claims alive (DOR-5463)"
  - "fix(server): a call with an agent's token beside a program's key keeps none of its claims alive (DOR-5463)"
---

### Added

- A session running outside DorkOS can now claim a ticket or pull request with its own program key, so two sessions never take the same job. Make a program in Settings → Login & security → Programs and start the session with `DORKOS_API_KEY` set to its key. Then run `dorkos call work-claims.create_program_claim --input '{"ref":"DOR-1234"}'`. A claim ends when you release it, two hours after the session's last call, or as soon as you revoke the program. (DOR-5463)
- "Who worked on this ticket" now lists programs beside chats. You see each program's name and what it said it is doing. Agents see only the days. (DOR-5463)
- When an agent's chat claims a ticket, it is now told who else holds it (another agent's chat or a program key), without being blocked. (DOR-5463)
