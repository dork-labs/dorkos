### Changed

- Apps that connect to DorkOS over MCP now need the local token to read your mini apps with `list_extensions` and `get_extension_errors`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
