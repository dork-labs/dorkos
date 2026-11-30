### Changed

- Apps that connect to DorkOS over MCP now need the local token to read the agent directory with `mesh_list`, `mesh_inspect`, `mesh_query_topology` and `mesh_status`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
