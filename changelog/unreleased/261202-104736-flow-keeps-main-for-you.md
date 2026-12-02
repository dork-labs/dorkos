---
covers:
  - "fix(accounts): an account an agent or a message names never reaches the main sign-in on the advisor's word alone"
---

### Fixed

- When Flow decides which accounts agents may use, an agent or an incoming message that names your main sign-in is now refused unless you turned on "Let agents use your main sign-in" in Settings → Runtimes. Before, Flow's answer alone could put that work on your main sign-in.
