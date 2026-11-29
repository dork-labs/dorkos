---
covers:
  - 'feat(api): the A2A fleet card answers at one address'
---

### Changed

- The DorkOS agent card for A2A now has one address: `/.well-known/agent-card.json`, the one the A2A standard names. The older `/.well-known/agent.json` address no longer answers. If you point an A2A client at DorkOS, use `/.well-known/agent-card.json`.
