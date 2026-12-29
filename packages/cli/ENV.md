<!-- Generated from packages/cli/src/env.ts and packages/cli/src/env-docs.ts. Do not edit by hand: pnpm vitest run packages/cli/src/__tests__/env-names.test.ts -u -->

# Environment variables: the dorkos command

Every environment variable read by the dorkos command. A name that is not here does nothing. Required means it will not start without it; Secret means its value must never be shown or logged.

- `APPDATA`: The Windows app settings folder, passed on to the tools that set up a space.
- `BETTER_AUTH_SECRET`: Secret that signs logins. The CLI only checks whether it is set. _Secret._
- `DORKOS_AGENT_TOKEN`: Set by DorkOS for an agent: says which agent a CLI command comes from. _Secret._
- `DORKOS_API_KEY`: A program's key, sent with each CLI call to the server. Wins over the saved key file. _Secret._
- `DORKOS_API_URL`: Set by DorkOS for an agent: the local server that started its turn, which CLI commands call unless DORKOS_PORT names another.
- `DORKOS_BOUNDARY`: Folder that limits which files DorkOS and its agents may reach. A command flag wins over it.
- `DORKOS_CLOUD_API_URL`: Address of DorkOS Cloud's service for credits and usage. The agent browser keeps its sign-ins out of saved logins.
- `DORKOS_CLOUD_URL`: Address of DorkOS Cloud. The agent browser keeps its sign-ins out of saved logins.
- `DORKOS_DEFAULT_CWD`: Folder that agents start in when nothing else names one. A command flag wins over it.
- `DORKOS_DISTRIBUTION`: Which kind of DorkOS this is. Only docker is kept; the CLI works out the rest itself.
- `DORKOS_LOG_LEVEL`: How much DorkOS logs, as a number from 0 (least) to 5 (most).
- `DORKOS_NO_NEWSLETTER_TIP`: Hides the one-time newsletter tip printed when DorkOS starts.
- `DORKOS_OPEN`: Set to false or 0 so starting DorkOS does not open a browser. A command flag wins over it.
- `DORKOS_PORT`: Port the server listens on, and the port CLI commands call. A command flag wins over it.
- `DORKOS_SESSION_ID`: Set by DorkOS in an agent's shell: the chat its turn runs in. Settings changes made there are the agent's.
- `DORKOS_STARTUP_RETRY_OF`: Set by DorkOS when it restarts a start that hung. Removed once read.
- `DORKOS_TELEMETRY_DEBUG`: Prints each telemetry report instead of sending it.
- `DORKOS_TELEMETRY_DISABLED`: Turns off every kind of telemetry, whatever the settings say.
- `DORKOS_TELEMETRY_SINK`: Where telemetry goes. Crash reports from the CLI are sent only when it names DorkOS or is unset.
- `DORKOS_UPDATE_CHECK_DISABLED`: Stops the CLI from checking for a newer version of DorkOS.
- `DORK_HOME`: Folder where DorkOS keeps its data.
- `DO_NOT_TRACK`: The common do-not-track switch. When on, DorkOS sends no telemetry at all.
- `EDITOR`: The text editor that opens the config file.
- `FLY_ACCESS_TOKEN`: A Fly token. When set, setup signs in to Fly with it instead of your saved Fly sign-in. _Secret._
- `FLY_API_TOKEN`: A Fly token, used when FLY_ACCESS_TOKEN is unset, instead of your saved Fly sign-in. _Secret._
- `FLY_CONFIG_DIR`: Where Fly's command line tool keeps its settings, passed on to it during setup.
- `GH_CONFIG_DIR`: Where GitHub's command line tool keeps its settings, passed on to it during setup.
- `HOME`: The user's home folder, passed on to the tools that set up a space.
- `INVOCATION_ID`: Set by systemd for each service it starts. On a computer too old for DorkOS, the service then stops once instead of restarting forever.
- `LOCALAPPDATA`: The Windows local app folder, set by the system, where Chrome is looked for.
- `LOG_LEVEL`: How much DorkOS logs, by level name. A command flag wins over it.
- `NEON_API_KEY`: A Neon key. When set, setup signs in to Neon with it instead of your saved Neon sign-in. _Secret._
- `NGROK_AUTHTOKEN`: Your ngrok token, used to open the tunnel. Wins over the saved one. _Secret._
- `NODE_ENV`: Whether the CLI runs in development, production or test mode.
- `NO_COLOR`: The common no-color switch. When set, links in the terminal print as plain text.
- `PATH`: Where programs are found, set by the system. Used to find Chrome and the tools that set up a space.
- `PROGRAMFILES`: The Windows programs folder, set by the system, where Chrome is looked for.
- `PROGRAMFILES(X86)`: The Windows 32-bit programs folder, set by the system, where Chrome is looked for.
- `SystemRoot`: The Windows system folder, set by the system, passed on to the tools that set up a space.
- `TERM`: The kind of terminal, set by the system. A dumb terminal gets plain-text links.
- `TUNNEL_AUTH`: User name and password that visitors must give to use your ngrok tunnel. _Secret._
- `TUNNEL_DOMAIN`: Your own domain name for the ngrok tunnel. Wins over the saved one.
- `USERPROFILE`: The Windows user's home folder, passed on to the tools that set up a space.
- `WAYLAND_DISPLAY`: The Linux Wayland screen, set by the system. Setup checks it to find the Wayland clipboard.
- `WINDIR`: The Windows folder, set by the system, passed on to the tools that set up a space.
- `XDG_CONFIG_HOME`: The Linux settings folder, passed on to the tools that set up a space.
- `XDG_RUNTIME_DIR`: The Linux run-time folder, set by the system. Setup checks it to find the Wayland clipboard.
