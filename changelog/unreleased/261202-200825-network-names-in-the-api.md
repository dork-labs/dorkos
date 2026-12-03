---
covers:
  - 'feat(api): say network in refusals and sign-in paths (DOR-5598)'
  - 'feat(server): the network route is "lan" (DOR-5598)'
  - 'fix(server): cards and audit rows stored before the network rename still read (DOR-5598)'
---

### Changed

- The API says "network" for a device on your network. A refusal there is `not_from_network`, the sign-in paths are `/api/network-sign-in/start` and `/api/network-sign-in/finish`, and a device signed in there is listed with the route `lan`. The names before them are gone. Only a script you wrote against the old names needs a change. If DorkOS was open on another device during the update, reload it there. (DOR-5598)
