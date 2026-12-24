---
covers:
  - "feat(api): a capability can require the Agent browser's own caller; its modes, profile list and stopping a share move onto the mount (DOR-4978)"
  - "refactor(server): build the Agent browser doors' deps beside the doors (DOR-4978)"
---

### Changed

- Three Agent browser controls now go through the same door as DorkOS's other actions: reading the browser modes, listing browser profiles, and stopping an agent using a profile. Nothing changes for you: the addresses, who may use them and every answer are the same.
- In the API document, `localBrowser.getCapabilities` is now `local-browser.get_modes`, `localBrowser.listProfiles` is now `local-browser.list_profiles`, and `localBrowser.deleteProfilesAgents` is now `local-browser.stop_profile_share`. A generated client needs regenerating.
