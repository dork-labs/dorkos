---
covers:
  - 'feat(runs): send to an agent from the command line and from MCP (DOR-5322, DOR-5323)'
  - "fix(cli): dorkos ask says when it is the agent's token that was refused (DOR-5322)"
  - 'feat(runs): an approved send or stop over MCP keeps its caller (DOR-5323)'
  - 'fix(cli): dorkos ask and run speak for an agent only on its own server (DOR-5322)'
  - 'fix(cli): dorkos run stop does not fail on a run that is still starting (DOR-5322)'
  - 'feat(runs): an agent send over MCP follows the same level rules as over HTTP (DOR-5323)'
  - 'feat(cli): dorkos ask and run print a reply as plain text in a terminal (DOR-5322)'
  - 'feat(cli): clean up terminal output for errors and JSON (DOR-5322)'
---

### Added

- You can now ask one of your agents something from the terminal: `dorkos ask <agent> "your words"`. Name the agent by its id, which `dorkos agent list` shows. The agent's reply prints as it is written. Add `--key <name>` to keep one conversation going across asks; leave it out to start a new chat each time.
- The first time you ask with a key, one line says who you are sending as and at what level. The command line's own saved key always runs at the lowest level. To let a script do more, make a separate key in Settings.
- If you press Ctrl-C, the agent keeps working. Read its reply later with `dorkos run show <run>`, or stop it with `dorkos run stop <run>`.
- Programs that talk to DorkOS over MCP get three new tools: `agent_send` to send to an agent, `runs_get` to read the reply, and `runs_halt` to stop the run. With `waitSeconds`, `agent_send` waits up to a minute and hands back the reply if the agent finishes in time. Agents in a chat keep using `chat_send`.
