---
covers:
  - 'feat(telemetry): standard gen_ai names on the turn span, read from the usage fold (DOR-5006)'
---

### Changed

- Read agent turns in any OpenTelemetry tool with the current standard names. Runtime spans now carry `gen_ai.provider.name`, `gen_ai.operation.name`, `gen_ai.conversation.id`, and prompt cache counts. Thinking tokens moved to `gen_ai.usage.reasoning.output_tokens`. `gen_ai.system` still works for now and will be removed in a later release.

### Fixed

- See the right totals for OpenCode turns in your own traces. A turn with several replies used to show only the last reply's cost and no output count. Your traces now match the turn usage DorkOS keeps.
- If you turned on sharing AI usage counts with DorkOS, OpenCode turns now send their output count and the whole turn's cost, not just the last reply's. Nothing new is shared.
