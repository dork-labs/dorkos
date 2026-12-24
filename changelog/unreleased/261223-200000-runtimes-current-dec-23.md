---
covers:
  - 'chore(runtimes): Claude Agent SDK 0.3.357, Codex 0.180.0, OpenCode 1.19.6 (DOR-5769)'
---

### Changed

- Claude Code, Codex and OpenCode are updated to their latest releases.
- In Claude Code chats, the Opus, Sonnet and Fable choices now pick Opus 5.6, Sonnet 5.6 and Fable 5.2. These are newer models, and their prices can differ from the ones they replace.

### Security

- If one of DorkOS's own safety checks on a Claude Code tool call fails to run, the call is now refused instead of going ahead.
