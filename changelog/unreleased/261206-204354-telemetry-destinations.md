---
covers:
  - 'feat(telemetry): owners can add their own destinations for usage data (DOR-5000)'
---

### Added

- The owner can now add up to five places of their own that receive usage data once a channel is on: a PostHog project, an OpenTelemetry logs endpoint, or another DorkOS-format ingest. They can also stop sending to dorkos.ai. For now this is done through the server's HTTP API (`/api/telemetry-destinations`); a Settings section is coming (DOR-5000)
- Once you have an owner account, adding a place, giving one a new address or key, and sending to dorkos.ai again each ask you to confirm it's you. Keys are kept in DorkOS's encrypted store and never shown again. Agents can't see or change where usage data goes. With no owner account and login off, any program on your computer that isn't an agent can change it, as with other owner-only settings (DOR-5000)
- A Test button's API sends one test event to a place you added, even one that's turned off, and says whether it arrived, never what the place answered. The event has no usage data, only your install's anonymous id (DOR-5000)
