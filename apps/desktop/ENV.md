<!-- Generated from apps/desktop/src/env.ts and apps/desktop/src/env-docs.ts. Do not edit by hand: pnpm vitest run apps/desktop/src/__tests__/env-docs.test.ts -u -->

# Environment variables: the DorkOS desktop app

The environment variables the DorkOS desktop app declares. Required means it will not start without it; Secret means its value must never be shown or logged.

- `DORKOS_BOUNDARY`: Folder that limits which files DorkOS and its agents may reach, ahead of the one saved in Settings.
- `DORKOS_DEFAULT_CWD`: Folder that agents start in, ahead of the one saved in Settings. Read by a packaged app before it starts the server.
- `DORKOS_DESKTOP_SUPPRESS_HEARTBEAT`: When 1, the app ignores the window saying it is alive, to test what happens when a window stops answering.
- `DORKOS_DESKTOP_SUPPRESS_INSTALL_PROMPT`: When 1, the app does not offer to move itself into the Applications folder, for test runs of a build kept elsewhere.
- `DORKOS_PARENT_PID`: Set by the app in development: the process the server watches, so the server exits when the app is gone.
- `DORKOS_PARENT_STARTED_AT`: Set by the app in development: when the watched process started, so a reused process number is not taken for it.
- `DORKOS_PORT`: Port the app would like the server to use, ahead of the one saved in config. The server process reads the port the app chose from it.
- `DORKOS_TELEMETRY_DEBUG`: Prints each of the app's own crash reports instead of sending it.
- `DORKOS_TELEMETRY_DISABLED`: Turns off telemetry and the app's own update checks. On a Mac the app also reads it from the login shell and passes it to the server.
- `DORKOS_TELEMETRY_SINK`: Where telemetry goes. The app's own crash reports are sent only when it names DorkOS or is unset.
- `DORKOS_UPDATE_CHECK_DISABLED`: Turns off the update checks the app makes on its own. Check for Updates in the app menu still works.
- `DORK_HOME`: Folder where DorkOS keeps its data. Used in development; a packaged app always uses the one in the home folder and sets it for the server.
- `DO_NOT_TRACK`: Turns off telemetry and the app's own update checks. On a Mac the app also reads it from the login shell and passes it to the server.
- `ELECTRON_RENDERER_URL`: Set by the dev build tool to where the window is served in development. The window loads it and the server is told to accept it.
- `NODE_EXTRA_CA_CERTS`: A certificate file Node trusts. The packaged app drops an exported one and gives agents the file chosen in Settings instead.
- `PATH`: Folders searched for programs. A packaged Mac app puts the login shell's folders in front before passing it to the server.
- `SHELL`: The person's login shell. The Mac app asks it for the PATH and switches a Finder launch misses, and uses it to find the dorkos command.
