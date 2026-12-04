---
covers:
  - 'feat(telemetry): one registry lists every event DorkOS can send, and the ingest refuses anything else (DOR-5001)'
---

### Changed

- See every event DorkOS can send, in one table on dorkos.ai/telemetry: when each is sent, its fields, and why we collect it. The table is built from the same list DorkOS checks each message against before it leaves your computer, and dorkos.ai now refuses any field that is not on that list (DOR-5001).
