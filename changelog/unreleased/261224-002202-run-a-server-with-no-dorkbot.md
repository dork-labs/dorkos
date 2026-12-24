---
covers:
  - 'feat(agents): a server can run with one agent and no DorkBot (DOR-5315)'
---

### Added

- A server can now run with just your own agent and no DorkBot. Set `agents.dorkBot` to `off` before its first start, or set `DORKOS_DORKBOT=off`, then add your agent with `dorkos agent create`. Turning it off never removes a DorkBot you already have. Things that need DorkBot say so plainly. (DOR-5315)
