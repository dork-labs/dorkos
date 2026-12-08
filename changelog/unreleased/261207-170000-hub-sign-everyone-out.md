---
covers:
  - 'feat(server): a hub can sign everyone out and re-key its computers when asked'
---

### Added

- A DorkOS in the cloud can now sign everyone out when DorkOS Cloud asks: every sign-in on every browser and phone ends, every API key stops working, link codes that haven't been used stop working, and linked computers must get a new key before they connect again. It all happens before your DorkOS serves anyone again, and its activity log records it
- A key set in the `MCP_API_KEY` environment variable can't be turned off this way. Change it yourself if you're asked to
