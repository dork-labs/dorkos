### Changed

- Apps that connect to DorkOS over MCP now need the local token to list message endpoints with `relay_list_endpoints` and chat routes with `binding_list`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
