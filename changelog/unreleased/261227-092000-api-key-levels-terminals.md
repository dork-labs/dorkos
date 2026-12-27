---
covers:
  - 'fix(auth): hardening for API keys that open terminals'
---

### Changed

- Hardening for API keys: opening a terminal with a key needs **Full autonomy**. With any other level, `POST /api/terminal` answers `403`. If a script gets that answer, open Settings → Login & security → Programs and set its key to **Full autonomy**, or open the terminal in the app. The key saved for the command line works on the computer DorkOS runs on.
- Lowering a key's level closes the terminals it opened.
- Terminal log lines use a short label.
