### Changed

- Apps that connect to DorkOS over MCP now need the local token to look up an agent with `get_agent`. Before, it worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS. `get_agent` now also answers like `agent.current`.
