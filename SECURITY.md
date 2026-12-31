# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them privately through
GitHub instead: on the repository page open **Security → Report a vulnerability**. You will
get an answer within a few days, and a fix is released as soon as possible.

If that option is not shown, contact the maintainer [@Schnuecks](https://github.com/Schnuecks)
through GitHub and ask for a private channel, without describing the problem publicly.

Helpful details: the ThreadFlow version (shown in **About ThreadFlow** by clicking the logo),
how it is deployed (behind a reverse proxy or directly), and the steps to reproduce.

## Supported versions

Security fixes go into the latest release. Please update to it before reporting.

## Scope

ThreadFlow talks to your Matter server, OpenThread border router, and optionally Home
Assistant and notification services.

Access:

- ThreadFlow has no built-in login. Run it on a trusted home network or behind a reverse
  proxy with HTTPS and authentication, or set `READ_ONLY=true`.
- With `READ_ONLY=true`, all device actions and state-changing API endpoints (markers,
  known problems, acknowledgements, dismissed notes, swap undo, and forced diagnostics
  refreshes) are refused on the server.
- The API only answers under IP addresses, local names, and the host names in `ALLOWED_HOSTS`
  and `PUBLIC_URL`. This keeps foreign web pages from reading the mesh through DNS rebinding.
- State-changing requests require `Content-Type: application/json` and a matching `Origin`
  and `Host` header.

Secrets and data handling:

- Thread network keys (network key, PSKc) are skipped when decoding the border router's
  operational dataset and are never stored, logged, or sent to the web client.
- Commissioning setup codes are never stored in the database or written to logs. Setup
  codes from an opened commissioning window are returned only to the caller, never broadcast
  over the event stream.
- Destructive actions (removing a controller fabric or removing an unreachable replaced
  node) require typing the device name to confirm. The Matter server's own fabric cannot be
  removed.
- Credentials (Home Assistant, MQTT, Pushover, ntfy) can be read from files (`*_FILE`).
  They are never logged or returned by the API.
- Device names, areas, and messages rendered in the web interface are escaped. External
  release-note and firmware links are restricted to `https://`. The client bundles its own
  scripts and fonts and loads nothing from third parties.

Outbound connections and container:

- With `FIRMWARE_CHECK=true` (default), ThreadFlow queries the Matter DCL using only vendor
  and product IDs and, when `otbr-info.json` reports a Nabu Casa radio, fetches public
  releases from GitHub. Setting `FIRMWARE_CHECK=false` turns off all outbound firmware
  lookups while still reading local versions from `otbr-info.json`.
- The container runs as an unprivileged user (`node`) on Alpine Linux with only the Node.js
  binary and no package managers (`npm`, `corepack`, `yarn`).
