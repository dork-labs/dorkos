---
covers:
  - 'feat(api): the mesh reads move onto the capability mount (DOR-4978)'
---

### Changed

- Reading one agent, its health, the agents it may reach, and the list of agent folders now go through the same door as DorkOS's other reads. Nothing changes for you: the addresses, the answers and who may read them are the same.
- In the API document, these four reads have new operation names: `mesh.getAgents` is now `mesh.get_agent`, `mesh.getAgentsHealth` is now `mesh.agent_health`, `mesh.getAgentsAccess` is now `mesh.list_reachable_agents`, and `mesh.getAgentsPaths` is now `mesh.list_agent_paths`. A generated client needs regenerating.
