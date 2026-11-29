---
covers:
  - 'fix(api): an agent asking about another agent no longer gets its private settings'
---

### Fixed

- An agent asking about another agent no longer gets that agent's private settings. Looking up one agent (`GET /api/mesh/agents/{id}`), the agents it can reach (`GET /api/mesh/agents/{id}/access`) and the list of agent folders (`GET /api/mesh/agents/paths`) now leave out another agent's instructions, permissions, MCP servers, workspace and folder when an agent asks, as the agent list already did. You, and an agent reading about itself, still see everything.
