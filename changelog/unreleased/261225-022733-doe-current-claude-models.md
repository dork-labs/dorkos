---
covers:
  - 'fix(doe): start on a current Claude model and keep long chats working on Claude 5.6'
---

### Fixed

- Setting up DorkOS's own engine with an Anthropic or OpenRouter key now starts on Claude Sonnet 5.6 when the service's model list can't be read. It used to start on Sonnet 4.5, which Anthropic has retired
- Chats on DorkOS's own engine no longer stop with an error on the newest Claude models after the agent finds a new tool or its instructions change
