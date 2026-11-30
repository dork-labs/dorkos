---
covers:
  - 'feat(api): your name, photo removal, claimed accounts and read positions move onto the capability mount, acting as you'
---

### Changed

- Changing your name, removing your photo, claiming an account on another app as yours (or taking that back), and marking a thread read now go through the same door as DorkOS's other actions. They still work from Wi-Fi, and each acts only as you.
- An agent whose access was turned off is now refused on these actions with a clear refusal that its permissions block them. Before, it was told DorkOS couldn't confirm who it was.
- A shared MCP key can no longer mark a thread read.
- Marking a thread read with no body now names the missing position in its error.
