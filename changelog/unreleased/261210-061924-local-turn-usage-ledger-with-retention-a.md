---
covers:
  - 'feat(runs): local turn usage ledger with retention and clear (DOR-5015, DOR-5017)'
  - 'fix(runs): turn usage keeps stops, pauses and runtime-opened endings right (DOR-5015)'
  - 'fix(runs): a pause-cut turn leaves its ledger row to the rerun (DOR-5015)'
---

### Added

- DorkOS now keeps its own record of what each agent turn used: tokens, cost, time and tool calls. It stays on your computer, works with usage sharing off, and is never sent anywhere. It keeps 13 months by default; change that with the `turnUsage.retentionMonths` setting, or clear it all at once.
