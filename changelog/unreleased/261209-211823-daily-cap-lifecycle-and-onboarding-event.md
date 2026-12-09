---
covers:
  - 'feat(telemetry): daily cap, lifecycle and onboarding events (DOR-5002)'
  - 'feat(telemetry): agent, room, connection and schedule events (DOR-5002)'
---

### Changed

- If you share anonymous usage data, DorkOS now also notes when it updates, which setup steps you finish, when it restarts, and where you turned sharing on. Turning sharing off sends nothing. It sends at most 60 of these a day, and never anything you wrote. The full list is on dorkos.ai/telemetry.
- Shared usage data now also counts, in rough ranges and fixed lists, the agents, rooms, chats, connected apps, mini apps and schedules you create and use. Never their names or what anyone wrote.
