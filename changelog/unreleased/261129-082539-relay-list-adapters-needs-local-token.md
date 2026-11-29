### Changed

- Apps that connect to DorkOS over MCP now need the local token to list chat connections with `relay_list_adapters`. Before, it worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
