---
covers:
  - 'fix(desktop): checking for updates in the app makes the update card appear'
---

### Changed

- The Mac and Windows apps notice a new version within about half an hour, and when you come back to the app, instead of every four hours

### Fixed

- Check for updates in the Mac or Windows app now finds the app's own new version, starts the download and shows the update card. Before, it could say a version was available while the card stayed away for hours
- Update messages now match how you installed DorkOS. A browser or phone connected to the Mac app is told to update on that Mac, not to run an npm command
