# Post-publish check: what it needs

`scripts/release-qa/postpub.sh --version X.Y.Z --out <dir>` checks one published release: npm, the tarball's
secret scan, Homebrew, the Docker images, the community image and its attestation, and the GitHub Release with
its desktop assets. `postpub/postpub.py` says what each row checks.

It writes `<out>/summary.txt` (one `PASS`/`FAIL`/`PENDING` line per row, then a `RESULT` line) and
`<out>/summary.json` (`{version, repo, started, finished, result, rows: [{row, name, status, detail}]}`), plus each
row's evidence files.

| Exit | Meaning                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | every row passed                                                                                                                      |
| 1    | a row failed                                                                                                                          |
| 3    | nothing failed, but a row is `PENDING`: a publish run is still queued or running, or the release is still a draft. Run it again later |
| 2    | bad arguments                                                                                                                         |

## Tools

| Tool            | Version                                                      | Used for                                                                                   |
| --------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| bash            | any                                                          | `postpub.sh` (it only starts Python)                                                       |
| Python 3        | 3.9 or newer, standard library only                          | every row (`python3 -I`)                                                                   |
| Node.js and npm | Node 22.22.3 or newer (the CLI's `engines`); CI uses Node 24 | `npm view`, `npm install`, `npm pack`, booting the CLI                                     |
| gh              | 2.49 or newer (for `gh attestation verify`)                  | runs, releases, the Homebrew formula, the attestation                                      |
| lsof            | any                                                          | the loopback-only listener watch in row 1. It's on `ubuntu-latest`; without it row 1 fails |

There's no Docker daemon and no curl. Registry manifests are read over HTTPS from Python. `gh attestation verify`
runs with an empty `DOCKER_CONFIG`, so no credential helper is ever called.

## Network hosts (outbound HTTPS only)

- `registry.npmjs.org`: `npm view`, `npm install`, `npm pack`.
- `api.github.com`: runs, releases, `releases/latest`, the Homebrew formula in `dork-labs/homebrew-dorkos`, and
  attestation bundles.
- `ghcr.io` and `pkg-containers.githubusercontent.com`: anonymous pull tokens, manifests, and the image config blob,
  which ghcr redirects to that second host.
- `registry-1.docker.io` and `auth.docker.io`: Docker Hub's anonymous token and manifests.
- `tuf-repo-cdn.sigstore.dev`: the Sigstore trust root that `gh attestation verify` fetches.
- `github.com`, `objects.githubusercontent.com` and `release-assets.githubusercontent.com`: only if one of dorkos's
  dependencies fetches a prebuilt binary during `npm install`.

## Token

`GH_TOKEN` must be a read-only token with these permissions:

- `contents: read`: releases and their assets, plus the public Homebrew tap;
- `actions: read`: `gh run list` for the four publish workflows;
- `attestations: read`: `gh attestation verify`.

No other secret is used. ghcr and Docker Hub are read anonymously. Only `gh` sees the token: `npm` and the
installed CLI run with `GH_TOKEN`, `GITHUB_TOKEN` and the enterprise token variables removed from their
environment, because they run the published package's code and its dependencies' install scripts.

## Runtime, ports and files

- About 30 s on a Mac, and probably 1 to 3 min on a hosted runner (most of it is `npm install`).
- Row 1 boots the CLI on `127.0.0.1:4799` (`--port` changes it). It uses a fresh `DORK_HOME` and `HOME`, plus
  `DORKOS_TEST_RUNTIME=true` and `DO_NOT_TRACK=1`, with relay and tunnel off. The server also opens a few ephemeral
  loopback ports. Any listener that isn't on loopback kills the boot and fails the row.
- Scratch space (the npm prefix, the boot home, the unpacked tarball) goes under `$RUNNER_TEMP`, or under `--out`
  when that isn't set. It's deleted at the end unless you pass `--keep-work`. Nothing is written outside it and
  `--out`.
- Don't run it until the publish workflows (`update-homebrew`, `publish-docker`, `publish-community`,
  `desktop-release`) have finished. While one is still running, its row is `PENDING` and the exit code is 3.
