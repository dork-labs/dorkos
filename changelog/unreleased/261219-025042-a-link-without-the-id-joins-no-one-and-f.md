---
covers:
  - 'fix(telemetry): a link without the id joins no one, and four smaller send fixes (DOR-5723)'
---

### Fixed

- If you linked this computer while feature-usage events were off and turned them on later, they no longer show as tied to your account. They stay anonymous until you link again.
- Events from connected apps no longer hide harmless details, such as an issue's key or a country code, by mistake. One-time codes are still hidden. This changes only what your agents see in those events; none of it goes into usage data.
- AI run data goes in batches of at most 100 events, and a clean shutdown sends everything still waiting.
