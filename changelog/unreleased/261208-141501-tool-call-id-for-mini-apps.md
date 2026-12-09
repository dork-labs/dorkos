---
covers:
  - "feat(extensions): a mini app's tool call carries a call id the core ties to its chat (DOR-5305)"
---

### Added

- Mini app tools now get a `callId` with each call: a fresh id for that one call, good only while it runs. It never names the chat that called. Tools that ignore it work exactly as before (DOR-5305).
