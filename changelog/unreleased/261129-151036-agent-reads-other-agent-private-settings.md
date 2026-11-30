---
covers:
  - 'fix(api): an agent asking about another agent no longer gets its private settings'
  - "fix(mesh): an agent's own directory tools leave out another agent's private settings too"
  - "fix(mesh): the agent resources an agent reads leave out another agent's private settings"
  - "fix(mesh): mesh_discover and mesh_register leave out another agent's private settings"
---

### Fixed

- An agent asking about another agent no longer gets that agent's private settings. Looking up one agent (`GET /api/mesh/agents/{id}`), the agents it can reach (`GET /api/mesh/agents/{id}/access`) and the list of agent folders (`GET /api/mesh/agents/paths`) now leave out another agent's instructions, permissions, MCP servers, workspace and folder when an agent asks, as the agent list already did. An agent's own directory tools (`mesh_list`, `mesh_inspect`, `mesh_query_topology`, `mesh_status`, and the agents `mesh_discover` and `mesh_register` report) follow the same rule, and so do the `dorkos://agents` resources, in a chat and over `/mcp`, and an agent that reaches its folder through a shortcut still counts as itself. You, and an agent reading about itself, still see everything.
