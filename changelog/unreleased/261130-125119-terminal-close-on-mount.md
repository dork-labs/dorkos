---
covers:
  - 'feat(api): closing a terminal moves onto the capability mount'
---

### Changed

- Closing a terminal tab works as before, with the same answers, and still not from a device on Wi-Fi. It now goes through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused when it tries to close a terminal, with a clear refusal that its permissions block it. Before, it could still close one.
