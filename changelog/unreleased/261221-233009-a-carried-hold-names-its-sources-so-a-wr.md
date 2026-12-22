---
covers:
  - 'feat(turn-power): a carried hold names its sources, so a write back to the one app it read skips the card'
  - "fix(turn-power): steered words join the running chat's sources; unseen chat history reads as unknown"
---

### Changed

- When one agent sends a message to another and everything it read came from one connected app, the second agent can now write back to that app without an approval card, if you turned on "Let agents write back without asking" for it. Anything else either agent read still asks first.
