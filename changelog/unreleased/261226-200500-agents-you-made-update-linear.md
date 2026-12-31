---
covers:
  - 'feat(connectors): agents you made can update Linear without asking, once you turn it on'
---

### Added

- Agents you made can create and edit Linear issues and comments without asking you each time. It starts off. DorkOS first checks that your issues aren't synced to another app, then shows one card on the Connections page where you can turn it on. Each change shows in Activity, and deleting still asks. Signing in to Linear again turns it off until DorkOS has checked the account again.
- With it on, when DorkOS can't tell who started an agent's work, it asks once. That yes covers all the Linear issue and comment changes in that piece of work, until the agent finishes or gets a new message. The card says so before you answer.
- Once an agent has changed Linear this way, reading any connected Linear account counts as outside text, even one on your trusted list, so agents may ask you more often about other things. Turning it off doesn't undo that. Your trusted sources list says so.
