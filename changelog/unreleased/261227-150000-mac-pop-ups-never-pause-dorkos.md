---
covers:
  - 'fix(desktop): message boxes on macOS never pause the app'
---

### Fixed

- On a Mac, "DorkOS is still running" and most other DorkOS messages with no window behind them no longer pause part of the app until you click them. Notifications, the menu bar icon and update checks keep going.
- If the Mac app warned that agents may not find some tools, it now keeps looking while the warning is open, and closes the warning once it finds them.
