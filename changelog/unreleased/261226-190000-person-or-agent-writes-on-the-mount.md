---
covers:
  - 'feat(server): name five more things a confirm hold may guard'
  - 'refactor(server): list the owner sentences for unlinking and model setup'
  - 'refactor(server): let the front-door bar guard eight more things'
  - 'refactor(server): let the front-door bar guard adding and removing a package source'
  - 'refactor(shared): list what a decision bar may guard besides permissions'
  - "refactor(server): run a decision bar's declared subject on the mount"
  - 'refactor(api): closed lists for how a capability answers and what it learns of its caller'
  - "refactor(api): split a capability's input and answer out of the mount"
  - 'refactor(api): a capability may pick its success status per call'
  - 'refactor(api): a capability may declare what its answer varies on'
  - "refactor(api): a capability's refusal may say how long to wait"
  - 'refactor(api): a capability may ask for a sign-in first'
  - "refactor(api): a capability's path segment may hold slashes"
  - 'refactor(api): a capability may take its whole JSON body as one field'
  - 'refactor(api): a capability may declare its own rate limit'
  - "refactor(api): a chat route's caller keeps its own name on the mount"
  - 'refactor(api): a capability may read which window called it'
  - 'refactor(api): a capability may read who is at the app'
  - 'refactor(api): a capability may read where an answer comes from'
  - 'refactor(api): what a capability opens may end with its sign-in'
  - 'refactor(api): a document capability gets its actor from the server'
  - 'refactor(api): a step-up hold may be bound to what the ask worked out'
  - "fix(api): a capability's declared headers go out on every refusal its handler gives"
  - 'refactor(server): give package sources a caller bar of their own'
  - 'refactor(server): the shared mount pieces pass the import and person-bar checks'
  - 'feat(api): one capability may hold a person and ask about an agent'
  - 'feat(api): installing, updating, linking and uninstalling a package, and applying a Shape, move onto the capability mount'
  - 'refactor(api): keep the list of split capabilities in its own file'
  - "feat(api): Activity never calls a person's own action an unidentified one"
  - 'refactor(marketplace): the tools and the HTTP doors share two limits without importing each other'
  - 'fix(marketplace): a package call by id keeps every field it was sent, and its refusal stays short in the log'
  - 'feat(marketplace): one approval can cover an update of several packages'
  - 'test(api): a turned-off agent beside a key raises no card on the split writes'
  - 'test(api): a key with no level is refused an uninstall in the contract suite'
  - 'feat(api): a key needs Full autonomy to change packages or switch to a Shape'
  - 'feat(api): a mounted action may need a key at Full autonomy'
  - 'refactor(api): the package preview route is given only the installer'
---

### Changed

- Installing, updating and uninstalling a package, running one from a folder, and switching to a Shape now go through the same door as DorkOS's other actions. DorkOS asks you to confirm it's you, or to approve an agent's request, wherever the action needs it.
- If a package's files change while you're confirming an install, DorkOS stops and asks you to look again, so what lands is always what you were asked about.

### Fixed

- When an agent that has to ask first updates several packages at once, you now get one card that names them all, and your yes covers exactly those.

### Note for people upgrading

- An API key needs **Full autonomy** to install, update, uninstall or link a package, or to switch to a Shape. A key at any other level gets a `403`. With Full autonomy, the key still waits for your yes wherever an agent would. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or make the change in the DorkOS app. The key saved for the command line works on the computer DorkOS runs on.
- If you generate a client from DorkOS's API document, four operation ids have new names, so regenerate it and update the method names you call. The paths stay the same. `marketplace.installPackages` is now `marketplace.install_package`, `marketplace.createUpdates` is `marketplace.apply_updates`, `marketplace.createDevLinks` is `marketplace.create_dev_link`, and `marketplace.createPackagesUninstall` is `marketplace.uninstall_package`.
