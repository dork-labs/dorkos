---
covers:
  - 'feat(api): agents, direct messages and conduct in a space move onto the capability mount'
---

### Changed

- Adding your agents to a space, direct messages there, and your own name, rules and reports go through the same door as DorkOS's other actions. Only you can use them: an agent or an API key is refused.

### Note for people upgrading

- To accept a space's rules through the API, use `PUT /api/communities/{ref}/rules/acceptance`. It replaces `POST /api/communities/{ref}/rules/accept`.
